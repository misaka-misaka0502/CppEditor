/* CppEditor 测试运行器（Windows）
 * 用途：抑制 Windows 错误报告弹窗，带超时运行被测程序，输出重定向到文件。
 * 用法：runner-helper.exe <timeout_ms> <memory_limit_bytes|0> <stdin_file|-> <stdout_file> <stderr_file> <exe> [args...]
 * 约定：正常结束时 helper 退出码 = 子进程退出码；超时时打印 TIMEOUT，超内存时打印 MEMORY_LIMIT。
 */
#include <windows.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <psapi.h>

static HANDLE open_input(const char *path, SECURITY_ATTRIBUTES *sa) {
    if (!path || strcmp(path, "-") == 0) {
        /* 无输入文件时用 NUL，子进程立即读到 EOF，不会阻塞 */
        return CreateFileA("NUL", GENERIC_READ, FILE_SHARE_READ, sa,
                           OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
    }
    return CreateFileA(path, GENERIC_READ, FILE_SHARE_READ, sa,
                       OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, NULL);
}

static HANDLE open_output(const char *path, SECURITY_ATTRIBUTES *sa) {
    return CreateFileA(path, GENERIC_WRITE, FILE_SHARE_READ, sa,
                       CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, NULL);
}

int main(int argc, char **argv) {
    /* 关键：抑制子进程的错误弹窗（“已停止工作”对话框等） */
    SetErrorMode(SEM_NOGPFAULTERRORBOX | SEM_FAILCRITICALERRORS | SEM_NOOPENFILEERRORBOX);

    if (argc < 7) {
        printf("usage: runner-helper timeout_ms memory_limit_bytes stdin stdout stderr exe [args...]\n");
        return 2;
    }
    DWORD timeout = (DWORD)strtoul(argv[1], NULL, 10);
    unsigned long long memoryLimit = _strtoui64(argv[2], NULL, 10);
    const char *inPath = argv[3];
    const char *outPath = argv[4];
    const char *errPath = argv[5];

    char cmd[32768] = { 0 };
    size_t pos = 0;
    for (int i = 6; i < argc && pos < sizeof(cmd) - 4; i++) {
        size_t l = strlen(argv[i]);
        if (pos + l + 3 > sizeof(cmd) - 2) break;
        int quote = strpbrk(argv[i], " \t\"") != NULL;
        if (quote) cmd[pos++] = '"';
        memcpy(cmd + pos, argv[i], l);
        pos += l;
        if (quote) cmd[pos++] = '"';
        cmd[pos++] = ' ';
    }
    cmd[pos] = 0;

    SECURITY_ATTRIBUTES sa;
    sa.nLength = sizeof(sa);
    sa.bInheritHandle = TRUE;
    sa.lpSecurityDescriptor = NULL;

    HANDLE hIn = open_input(inPath, &sa);
    HANDLE hOut = open_output(outPath, &sa);
    HANDLE hErr = open_output(errPath, &sa);
    if (!hOut || !hErr) {
        printf("output file error\n");
        return 2;
    }

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    memset(&si, 0, sizeof(si));
    memset(&pi, 0, sizeof(pi));
    si.cb = sizeof(si);
    si.dwFlags = STARTF_USESTDHANDLES;
    si.hStdInput = hIn;
    si.hStdOutput = hOut;
    si.hStdError = hErr;

    /* 创建 Job Object 用于统计整个进程树的峰值内存 */
    HANDLE job = CreateJobObjectW(NULL, NULL);
    if (job) {
        JOBOBJECT_EXTENDED_LIMIT_INFORMATION jobInfo;
        memset(&jobInfo, 0, sizeof(jobInfo));
        jobInfo.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jobInfo, sizeof(jobInfo));
    }

    BOOL ok = CreateProcessA(NULL, cmd, NULL, NULL, TRUE,
                             CREATE_NO_WINDOW | CREATE_SUSPENDED, NULL, NULL, &si, &pi);
    CloseHandle(hIn);
    CloseHandle(hOut);
    CloseHandle(hErr);
    if (!ok) {
        printf("spawn error %lu\n", (unsigned long)GetLastError());
        if (job) CloseHandle(job);
        return 3;
    }

    BOOL inJob = FALSE;
    if (job) {
        inJob = AssignProcessToJobObject(job, pi.hProcess);
    }
    ResumeThread(pi.hThread);
    CloseHandle(pi.hThread);

    DWORD code = 0xC0000000;
    SIZE_T peak = 0;
    int timedOut = 0;
    int memoryExceeded = 0;
    ULONGLONG startTick = GetTickCount64();

    if (inJob) {
        for (;;) {
            DWORD wait = WaitForSingleObject(pi.hProcess, 20);
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION q;
            memset(&q, 0, sizeof(q));
            if (QueryInformationJobObject(job, JobObjectExtendedLimitInformation, &q, sizeof(q), NULL)) {
                if (q.PeakJobMemoryUsed > peak) peak = q.PeakJobMemoryUsed;
                if (memoryLimit > 0 && (unsigned long long)q.PeakJobMemoryUsed > memoryLimit) {
                    memoryExceeded = 1;
                    TerminateJobObject(job, 0xC0000017);
                    break;
                }
            }
            if (wait == WAIT_OBJECT_0 || wait == WAIT_FAILED) break;
            if (GetTickCount64() - startTick >= timeout) {
                timedOut = 1;
                TerminateJobObject(job, 0xC0000409);
                break;
            }
        }
        WaitForSingleObject(pi.hProcess, 3000);
        if (!timedOut && !memoryExceeded) {
            GetExitCodeProcess(pi.hProcess, &code);
        }
    } else {
        /* Job 不可用时退化为轮询子进程工作集 */
        HANDLE h = OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, FALSE, pi.dwProcessId);
        if (h) {
            for (;;) {
                PROCESS_MEMORY_COUNTERS pmc;
                if (GetProcessMemoryInfo(h, &pmc, sizeof(pmc)) && pmc.WorkingSetSize > peak) {
                    peak = pmc.WorkingSetSize;
                }
                if (memoryLimit > 0 && (unsigned long long)peak > memoryLimit) {
                    memoryExceeded = 1;
                    TerminateProcess(pi.hProcess, 0xC0000017);
                    break;
                }
                DWORD wr = WaitForSingleObject(pi.hProcess, 20);
                if (wr == WAIT_OBJECT_0) break;
                if (wr == WAIT_FAILED) break;
                if (GetTickCount64() - startTick >= timeout) {
                    timedOut = 1;
                    TerminateProcess(pi.hProcess, 0xC0000409);
                    break;
                }
            }
            PROCESS_MEMORY_COUNTERS pmc;
            if (GetProcessMemoryInfo(h, &pmc, sizeof(pmc)) && pmc.WorkingSetSize > peak) {
                peak = pmc.WorkingSetSize;
            }
            CloseHandle(h);
        }
        if (!timedOut && !memoryExceeded) {
            GetExitCodeProcess(pi.hProcess, &code);
        }
    }

    if (timedOut) printf("TIMEOUT\n");
    if (memoryExceeded) printf("MEMORY_LIMIT\n");
    printf("PEAK_MEMORY %llu\n", (unsigned long long)peak);
    fflush(stdout);
    if (job) CloseHandle(job);
    CloseHandle(pi.hProcess);
    return (int)code;
}
