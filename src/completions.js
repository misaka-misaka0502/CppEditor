'use strict';

// C++ 代码补全：关键字 / 类型 / 头文件 / STL API / 用户符号 / 片段

const CPP_KEYWORDS = [
  'alignas', 'alignof', 'and', 'and_eq', 'asm', 'atomic_cancel', 'atomic_commit',
  'atomic_noexcept', 'auto', 'bitand', 'bitor', 'bool', 'break', 'case', 'catch',
  'char', 'char8_t', 'char16_t', 'char32_t', 'class', 'compl', 'concept', 'const',
  'consteval', 'constexpr', 'constinit', 'const_cast', 'continue', 'co_await',
  'co_return', 'co_yield', 'decltype', 'default', 'delete', 'do', 'double',
  'dynamic_cast', 'else', 'enum', 'explicit', 'export', 'extern', 'false', 'float',
  'for', 'friend', 'goto', 'if', 'inline', 'int', 'long', 'mutable', 'namespace',
  'new', 'noexcept', 'not', 'not_eq', 'nullptr', 'operator', 'or', 'or_eq',
  'private', 'protected', 'public', 'reflexpr', 'register', 'reinterpret_cast',
  'requires', 'return', 'short', 'signed', 'sizeof', 'static', 'static_assert',
  'static_cast', 'struct', 'switch', 'synchronized', 'template', 'this',
  'thread_local', 'throw', 'true', 'try', 'typedef', 'typeid', 'typename', 'union',
  'unsigned', 'using', 'virtual', 'void', 'volatile', 'wchar_t', 'while', 'xor',
  'xor_eq'
];

const CPP_TYPES = [
  'int', 'char', 'float', 'double', 'bool', 'long', 'short', 'unsigned', 'signed',
  'void', 'size_t', 'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t',
  'uint16_t', 'uint32_t', 'uint64_t', 'ptrdiff_t', 'nullptr_t',
  'std::string', 'std::string_view', 'std::vector', 'std::array', 'std::map',
  'std::unordered_map', 'std::set', 'std::unordered_set', 'std::list',
  'std::deque', 'std::stack', 'std::queue', 'std::priority_queue', 'std::pair',
  'std::tuple', 'std::optional', 'std::variant', 'std::any',
  'std::unique_ptr', 'std::shared_ptr', 'std::weak_ptr',
  'std::ifstream', 'std::ofstream', 'std::fstream',
  'std::stringstream', 'std::istringstream', 'std::ostringstream',
  'std::function', 'std::thread', 'std::mutex', 'std::atomic', 'std::span',
  'std::path', 'std::regex', 'std::complex', 'std::byte', 'std::initializer_list'
];

const CPP_HEADERS = [
  'iostream', 'fstream', 'sstream', 'iomanip', 'string', 'string_view', 'vector',
  'array', 'deque', 'list', 'forward_list', 'map', 'unordered_map', 'set',
  'unordered_set', 'multiset', 'unordered_multiset', 'multimap',
  'unordered_multimap', 'stack', 'queue', 'priority_queue', 'algorithm',
  'numeric', 'functional', 'iterator', 'utility', 'memory', 'thread', 'mutex',
  'atomic', 'chrono', 'random', 'regex', 'filesystem', 'cmath', 'cstdio',
  'cstdlib', 'cstring', 'ctime', 'cctype', 'climits', 'cfloat', 'limits',
  'typeinfo', 'type_traits', 'initializer_list', 'tuple', 'bitset', 'exception',
  'stdexcept', 'new', 'complex', 'valarray', 'cstdint', 'cstddef', 'cstdarg',
  'cassert', 'optional', 'variant', 'any', 'span', 'ranges', 'concepts',
  'compare', 'coroutine', 'cstdbool', 'cuchar', 'cwchar', 'cwctype', 'csetjmp',
  'csignal', 'cerrno', 'clocale', 'ciso646', 'cstring'
];

// 每个头文件对应的符号表：字符串 = 普通符号；[标签, 签名, 说明] = 函数
const STL_API = {
  iostream: [
    ['cout', 'std::ostream& std::cout', '标准输出流'], 'cin', 'cerr', 'clog',
    ['endl', 'std::endl', '输出换行并刷新'], 'ends', 'flush', 'ws',
    'wcout', 'wcin', 'wcerr', 'wclog', 'boolalpha', 'noboolalpha', 'dec', 'hex',
    'oct', 'left', 'right', 'internal', 'fixed', 'scientific', 'showbase',
    'noshowbase', 'showpoint', 'showpos', 'skipws', 'noskipws', 'uppercase',
    'nouppercase', 'unitbuf', 'nounitbuf'
  ],
  string: [
    ['string', 'std::string', '字符串类型'], 'getline', 'stoi', 'stol', 'stoll',
    'stoul', 'stoull', 'stof', 'stod', 'stold', 'to_string',
    ['size', 'size_t size() const', '字符个数'], 'length', ['empty', 'bool empty() const', '是否为空'],
    'clear', ['append', 'string& append(const string& str)', '追加字符串'],
    ['push_back', 'void push_back(char ch)', '末尾追加字符'],
    ['pop_back', 'void pop_back()', '删除末尾字符'], 'assign', 'insert', 'erase',
    ['replace', 'string& replace(size_t pos, size_t len, const string& str)', '替换子串'],
    'swap', 'compare', 'find', 'rfind', 'find_first_of', 'find_last_of',
    'find_first_not_of', 'find_last_not_of',
    ['substr', 'string substr(size_t pos = 0, size_t len = npos) const', '取子串'],
    ['c_str', 'const char* c_str() const', 'C 字符串指针'],
    ['data', 'const char* data() const', '数据指针'], 'copy', 'resize', 'reserve',
    'capacity', 'front', 'back', 'at', 'begin', 'end', 'rbegin', 'rend',
    'starts_with', 'ends_with', 'contains'
  ],
  vector: [
    ['vector', 'std::vector<T>', '动态数组'], 'push_back', 'pop_back', 'size',
    'empty', 'capacity', 'reserve', 'resize', 'shrink_to_fit', 'clear', 'assign',
    ['at', 'T& at(size_type pos)', '带边界检查访问'], 'front', 'back',
    ['data', 'T* data()', '数据指针'], 'begin', 'end', 'rbegin', 'rend',
    'insert', 'erase', 'emplace_back', 'emplace', 'swap'
  ],
  array: [
    ['array', 'std::array<T, N>', '定长数组'], 'size', 'empty', 'fill', 'at',
    'front', 'back', 'data', 'begin', 'end', 'rbegin', 'rend', 'max_size', 'swap'
  ],
  deque: [
    ['deque', 'std::deque<T>', '双端队列'], 'push_back', 'push_front', 'pop_back',
    'pop_front', 'size', 'empty', 'clear', 'at', 'front', 'back', 'begin', 'end',
    'insert', 'erase', 'emplace_back', 'emplace_front', 'resize', 'swap'
  ],
  list: [
    ['list', 'std::list<T>', '双向链表'], 'push_back', 'push_front', 'pop_back',
    'pop_front', 'size', 'empty', 'clear', 'front', 'back', 'begin', 'end',
    'insert', 'erase', 'emplace_back', 'emplace_front', 'sort', 'reverse',
    'unique', 'merge', 'splice', 'remove', 'remove_if', 'swap'
  ],
  map: [
    ['map', 'std::map<K, V>', '有序映射'], 'insert', 'emplace', 'try_emplace',
    ['find', 'iterator find(const K& key)', '按键查找'], 'count', 'contains',
    ['at', 'V& at(const K& key)', '带检查访问'], 'size', 'empty', 'clear',
    'erase', 'begin', 'end', 'rbegin', 'rend', 'lower_bound', 'upper_bound',
    'equal_range', 'swap'
  ],
  unordered_map: [
    ['unordered_map', 'std::unordered_map<K, V>', '哈希映射'], 'insert', 'emplace',
    'try_emplace', 'find', 'count', 'contains', 'at', 'size', 'empty', 'clear',
    'erase', 'begin', 'end', 'bucket_count', 'load_factor', 'max_load_factor',
    'reserve', 'rehash', 'swap'
  ],
  set: [
    ['set', 'std::set<T>', '有序集合'], 'insert', 'emplace', 'find', 'count',
    'contains', 'size', 'empty', 'clear', 'erase', 'begin', 'end', 'rbegin',
    'rend', 'lower_bound', 'upper_bound', 'equal_range', 'swap'
  ],
  unordered_set: [
    ['unordered_set', 'std::unordered_set<T>', '哈希集合'], 'insert', 'emplace',
    'find', 'count', 'contains', 'size', 'empty', 'clear', 'erase', 'begin',
    'end', 'bucket_count', 'load_factor', 'max_load_factor', 'reserve', 'rehash',
    'swap'
  ],
  stack: [
    ['stack', 'std::stack<T>', '栈'], 'push', 'pop', ['top', 'T& top()', '栈顶'],
    'size', 'empty', 'emplace', 'swap'
  ],
  queue: [
    ['queue', 'std::queue<T>', '队列'], 'push', 'pop', 'front', 'back', 'size',
    'empty', 'emplace', 'swap'
  ],
  priority_queue: [
    ['priority_queue', 'std::priority_queue<T>', '优先队列'], 'push', 'pop',
    ['top', 'const T& top()', '堆顶'], 'size', 'empty', 'emplace', 'swap'
  ],
  algorithm: [
    ['sort', 'sort(first, last)', '排序'], 'stable_sort', 'partial_sort',
    'nth_element', ['reverse', 'reverse(first, last)', '反转'], 'rotate',
    'fill', 'fill_n', 'generate', 'for_each', 'transform', 'copy', 'copy_if',
    'move', 'remove', 'remove_if', 'unique', 'replace', 'replace_if', 'swap',
    'iter_swap', 'find', 'find_if', 'find_if_not', 'count', 'count_if',
    ['min', 'min(a, b)', '最小值'], ['max', 'max(a, b)', '最大值'], 'minmax',
    'clamp', 'accumulate', 'reduce', 'inner_product', 'partial_sum',
    'adjacent_difference', 'binary_search', 'lower_bound', 'upper_bound',
    'equal_range', 'merge', 'inplace_merge', 'is_sorted', 'is_sorted_until',
    'next_permutation', 'prev_permutation', 'shuffle', 'all_of', 'any_of',
    'none_of', 'search', 'mismatch', 'equal', 'lexicographical_compare',
    'make_heap', 'push_heap', 'pop_heap', 'sort_heap', 'iota'
  ],
  numeric: [
    'accumulate', 'inner_product', 'partial_sum', 'adjacent_difference', 'iota',
    'gcd', 'lcm', 'reduce', 'transform_reduce', 'exclusive_scan', 'inclusive_scan'
  ],
  cmath: [
    ['sqrt', 'double sqrt(double x)', '平方根'], 'cbrt',
    ['pow', 'double pow(double base, double exp)', '幂'], 'exp', 'log', 'log10',
    'log2', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'sinh', 'cosh',
    'tanh', 'floor', 'ceil', 'round', 'trunc', 'abs', 'fabs', 'fmod', 'remainder',
    'hypot', 'fmax', 'fmin', 'isnan', 'isinf', 'signbit', 'copysign', 'lerp'
  ],
  cstdio: [
    ['printf', 'int printf(const char* fmt, ...)', '格式化输出'],
    ['fprintf', 'int fprintf(FILE* stream, const char* fmt, ...)', '格式化写入文件'],
    ['sprintf', 'int sprintf(char* buf, const char* fmt, ...)', '格式化到缓冲区'],
    ['snprintf', 'int snprintf(char* buf, size_t n, const char* fmt, ...)', '安全格式化'],
    'scanf', 'fscanf', 'sscanf', 'fopen', 'fclose', 'fread', 'fwrite', 'fgetc',
    'fgets', 'fputc', 'fputs', 'getchar', 'putchar', 'puts', 'feof', 'ferror',
    'fseek', 'ftell', 'rewind', 'perror', 'remove', 'rename', 'tmpfile',
    'stdin', 'stdout', 'stderr', 'EOF', 'NULL'
  ],
  cstdlib: [
    'malloc', 'calloc', 'realloc', 'free', 'atoi', 'atol', 'atof', 'strtol',
    'strtod', 'rand', 'srand', 'exit', 'abort', 'atexit', 'system', 'getenv',
    'abs', 'labs', 'llabs', 'qsort', 'bsearch', 'div', 'EXIT_SUCCESS',
    'EXIT_FAILURE', 'RAND_MAX'
  ],
  cstring: [
    'strlen', 'strcmp', 'strncmp', 'strcpy', 'strncpy', 'strcat', 'strncat',
    'strchr', 'strrchr', 'strstr', 'strtok', 'memset', 'memcpy', 'memmove',
    'memcmp', 'strerror'
  ],
  cctype: [
    'isalpha', 'isdigit', 'isalnum', 'isspace', 'isupper', 'islower', 'ispunct',
    'iscntrl', 'isprint', 'isgraph', 'isxdigit', 'toupper', 'tolower'
  ],
  fstream: [
    ['ifstream', 'std::ifstream', '读文件流'], ['ofstream', 'std::ofstream', '写文件流'],
    ['fstream', 'std::fstream', '读写文件流'], 'open', 'close', 'is_open',
    'read', 'write', 'getline', 'tellg', 'seekg', 'tellp', 'seekp', 'flush',
    'good', 'bad', 'fail', 'eof', 'peek', 'putback', 'ignore', 'get', 'put'
  ],
  sstream: [
    ['stringstream', 'std::stringstream', '字符串流'],
    ['istringstream', 'std::istringstream', '输入字符串流'],
    ['ostringstream', 'std::ostringstream', '输出字符串流'],
    'str', 'clear', 'good', 'bad', 'fail', 'eof'
  ],
  iomanip: [
    'setw', 'setprecision', 'setfill', 'setbase', 'setiosflags', 'resetiosflags'
  ],
  limits: [['numeric_limits', 'std::numeric_limits<T>', '数值极限'], 'max', 'min', 'lowest', 'epsilon', 'infinity', 'quiet_NaN', 'digits', 'digits10', 'is_integer', 'is_signed', 'is_exact', 'radix'],
  memory: [
    ['unique_ptr', 'std::unique_ptr<T>', '独占智能指针'],
    ['shared_ptr', 'std::shared_ptr<T>', '共享智能指针'],
    ['weak_ptr', 'std::weak_ptr<T>', '弱引用指针'],
    ['make_unique', 'make_unique<T>(args...)', '创建 unique_ptr'],
    ['make_shared', 'make_shared<T>(args...)', '创建 shared_ptr'],
    'allocate_shared', 'dynamic_pointer_cast', 'static_pointer_cast',
    'const_pointer_cast', 'default_delete'
  ],
  utility: [
    ['pair', 'std::pair<T1, T2>', '二元组'], 'make_pair',
    ['move', 'move(obj)', '转为右值引用'], 'forward', 'swap', 'exchange',
    'as_const', 'declval'
  ],
  thread: [
    ['thread', 'std::thread', '线程'], 'join', 'detach', 'joinable', 'get_id',
    'hardware_concurrency', 'this_thread', 'sleep_for', 'sleep_until', 'yield'
  ],
  mutex: [
    ['mutex', 'std::mutex', '互斥锁'], 'recursive_mutex', 'timed_mutex',
    'recursive_timed_mutex', ['lock_guard', 'std::lock_guard<T>', 'RAII 锁'],
    ['unique_lock', 'std::unique_lock<T>', '可手动解锁的锁'], 'shared_mutex',
    'shared_lock', 'lock', 'try_lock', 'once_flag', 'call_once'
  ],
  chrono: [
    'duration', 'time_point', 'system_clock', 'steady_clock',
    'high_resolution_clock', 'hours', 'minutes', 'seconds', 'milliseconds',
    'microseconds', 'nanoseconds', 'duration_cast', 'time_point_cast', 'now'
  ],
  random: [
    'mt19937', 'mt19937_64', 'default_random_engine', 'random_device',
    'uniform_int_distribution', 'uniform_real_distribution',
    'normal_distribution', 'bernoulli_distribution', 'seed_seq'
  ],
  tuple: [
    ['tuple', 'std::tuple<...>', '元组'], 'make_tuple', 'tie', 'get',
    'tuple_size', 'tuple_element', 'apply'
  ],
  functional: [
    ['function', 'std::function<R(Args...)>', '可调用对象包装'], 'bind', 'ref',
    'cref', 'placeholders', 'greater', 'less', 'equal_to', 'not_equal_to',
    'hash', 'plus', 'minus', 'multiplies', 'divides', 'modulus', 'negate',
    'logical_and', 'logical_or', 'logical_not'
  ],
  iterator: [
    'begin', 'end', 'rbegin', 'rend', 'cbegin', 'cend', 'next', 'prev', 'advance',
    'distance', 'back_inserter', 'front_inserter', 'inserter',
    'make_move_iterator', 'ostream_iterator', 'istream_iterator'
  ],
  optional: [
    ['optional', 'std::optional<T>', '可能为空的包装'], 'nullopt', 'has_value',
    'value', 'value_or', 'emplace', 'reset', 'make_optional', 'in_place'
  ],
  variant: [
    ['variant', 'std::variant<...>', '类型安全联合'], 'holds_alternative', 'get',
    'get_if', 'visit', 'monostate', 'valueless_by_exception'
  ],
  any: [
    ['any', 'std::any', '可保存任意类型'], 'any_cast', 'make_any', 'has_value',
    'type', 'reset', 'bad_any_cast'
  ],
  string_view: [
    ['string_view', 'std::string_view', '只读字符串视图'], 'remove_prefix',
    'remove_suffix', 'substr', 'size', 'length', 'empty', 'front', 'back', 'data',
    'at', 'begin', 'end', 'find', 'rfind', 'compare', 'starts_with', 'ends_with'
  ],
  span: [
    ['span', 'std::span<T>', '连续区间视图'], 'size', 'empty', 'data', 'front',
    'back', 'at', 'begin', 'end', 'subspan', 'first', 'last', 'size_bytes'
  ],
  filesystem: [
    ['path', 'std::filesystem::path', '路径类型'], 'exists', 'is_directory',
    'is_regular_file', 'create_directory', 'create_directories', 'remove',
    'remove_all', 'rename', 'copy', 'copy_file', 'current_path',
    'temp_directory_path', 'absolute', 'canonical', 'relative', 'file_size',
    'last_write_time', 'directory_iterator', 'recursive_directory_iterator',
    'space'
  ],
  regex: [
    ['regex', 'std::regex', '正则表达式'], 'regex_match', 'regex_search',
    'regex_replace', 'smatch', 'cmatch', 'ssub_match', 'regex_iterator',
    'regex_token_iterator'
  ],
  type_traits: [
    'is_integral', 'is_floating_point', 'is_pointer', 'is_reference', 'is_const',
    'is_same', 'is_base_of', 'is_convertible', 'enable_if', 'conditional',
    'remove_reference', 'remove_const', 'remove_pointer', 'decay',
    'invoke_result', 'underlying_type', 'is_enum', 'is_class', 'is_void',
    'is_arithmetic', 'is_signed', 'is_unsigned', 'is_array', 'is_function',
    'is_move_constructible', 'is_copy_constructible', 'is_trivially_copyable',
    'is_polymorphic', 'is_abstract', 'is_final', 'is_empty', 'common_type',
    'make_unsigned', 'make_signed', 'add_pointer', 'add_lvalue_reference',
    'add_rvalue_reference', 'is_trivial', 'is_standard_layout', 'is_aggregate',
    'is_destructible', 'is_nothrow_move_constructible'
  ],
  atomic: [
    ['atomic', 'std::atomic<T>', '原子类型'], 'atomic_flag', 'load', 'store',
    'exchange', 'compare_exchange_weak', 'compare_exchange_strong', 'fetch_add',
    'fetch_sub', 'fetch_and', 'fetch_or', 'fetch_xor'
  ],
  exception: [
    ['exception', 'std::exception', '异常基类'], 'bad_exception',
    ['what', 'virtual const char* what() const', '错误描述']
  ],
  stdexcept: [
    'runtime_error', 'logic_error', 'out_of_range', 'invalid_argument',
    'length_error', 'overflow_error', 'underflow_error', 'range_error',
    'domain_error'
  ],
  new: [['bad_alloc', 'std::bad_alloc', '内存分配失败异常'], 'nothrow'],
  cstdint: ['int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t'],
  cstddef: ['size_t', 'ptrdiff_t', 'nullptr_t', 'NULL', 'offsetof'],
  ctime: ['time', 'clock', 'difftime', 'mktime', 'localtime', 'gmtime', 'strftime', 'time_t', 'clock_t', 'tm'],
  bitset: [['bitset', 'std::bitset<N>', '位集'], 'set', 'reset', 'flip', 'test', 'count', 'size', 'any', 'none', 'all', 'to_string', 'to_ulong', 'to_ullong'],
  cassert: ['assert'],
  complex: [['complex', 'std::complex<T>', '复数类型'], 'real', 'imag', 'abs', 'arg', 'norm', 'conj', 'polar']
};

const SNIPPETS = [
  {
    label: 'main',
    insertText: 'int main() {\n\t${1}\n\treturn 0;\n}',
    doc: 'main 函数骨架'
  },
  {
    label: 'class',
    insertText: 'class ${1:Name} {\npublic:\n\t${1:Name}() = default;\n\nprivate:\n\t${2}\n};',
    doc: '类骨架'
  },
  {
    label: 'struct',
    insertText: 'struct ${1:Name} {\n\t${2}\n};',
    doc: '结构体骨架'
  },
  {
    label: 'lambda',
    insertText: '[${1:}](${2:args}) {\n\t${3}\n}',
    doc: 'Lambda 表达式'
  },
  {
    label: 'namespace',
    insertText: 'namespace ${1:name} {\n\t${2}\n}',
    doc: '命名空间'
  },
  {
    label: 'enum',
    insertText: 'enum class ${1:Name} {\n\t${2}\n};',
    doc: '强类型枚举'
  },
  {
    label: 'template',
    insertText: 'template <typename ${1:T}>\n${2}',
    doc: '模板声明'
  },
  {
    label: 'include',
    insertText: 'include',
    doc: 'include 指令（保留 # 前缀）'
  },
  {
    label: 'all',
    insertText: '${1:vec}.begin(), ${1:vec}.end()',
    doc: 'begin()/end() 容器区间（Tab 修改容器名，联动更新）'
  }
];

const CACHE = new Map(); // model.id -> { versionId, words, funcs, types }
const MAX_WORD_SUGGESTIONS = 300;
const STL_MEMBER_TYPES = [
  'string', 'string_view', 'vector', 'array', 'deque', 'list', 'map',
  'unordered_map', 'set', 'unordered_set', 'stack', 'queue', 'priority_queue',
  'optional', 'variant', 'any', 'span', 'filesystem', 'regex', 'bitset',
  'complex', 'thread', 'mutex', 'atomic'
];

function initCppCompletions(monaco, getEditor, isSemanticReady) {
  function isInSnippet() {
    try {
      const ed = getEditor ? getEditor() : null;
      if (!ed) return false;
      const c = ed.getContribution('snippetController2');
      return !!(c && c.isInSnippet && c.isInSnippet());
    } catch {
      return false;
    }
  }

  const wordRe = /\b([A-Za-z_]\w*)\b/g;
  const funcRe = /\b([A-Za-z_]\w*)\s*\(/g;
  const typeRe = /\b(?:class|struct|enum|typedef|using)\s+([A-Za-z_]\w*)/g;

  function collectModelSymbols(model) {
    const cached = CACHE.get(model.id);
    if (cached && cached.versionId === model.getVersionId()) return cached;
    const text = model.getValue();
    const words = new Set();
    const funcs = new Set();
    const types = new Set();
    let m;
    funcRe.lastIndex = 0;
    while ((m = funcRe.exec(text))) funcs.add(m[1]);
    typeRe.lastIndex = 0;
    while ((m = typeRe.exec(text))) types.add(m[1]);
    wordRe.lastIndex = 0;
    while ((m = wordRe.exec(text))) {
      const w = m[1];
      if (CPP_KEYWORDS.includes(w) || CPP_TYPES.includes(w) || w.length < 2) continue;
      words.add(w);
    }
    const result = { versionId: model.getVersionId(), words, funcs, types };
    CACHE.set(model.id, result);
    return result;
  }

  function includedHeaders(model) {
    const headers = new Set();
    const text = model.getValue();
    const re = /#include\s*[<"]([A-Za-z0-9_./]+)[>"]/g;
    let m;
    while ((m = re.exec(text))) {
      let name = m[1];
      // 将 C 风格头文件映射到 C++ 风格
      const map = {
        'stdio.h': 'cstdio', 'stdlib.h': 'cstdlib', 'string.h': 'cstring',
        'math.h': 'cmath', 'ctype.h': 'cctype', 'time.h': 'ctime',
        'limits.h': 'climits', 'float.h': 'cfloat', 'stdint.h': 'cstdint',
        'stddef.h': 'cstddef', 'assert.h': 'cassert', 'stdarg.h': 'cstdarg',
        'setjmp.h': 'csetjmp', 'signal.h': 'csignal', 'errno.h': 'cerrno',
        'locale.h': 'clocale', 'wchar.h': 'cwchar', 'wctype.h': 'cwctype',
        'iso646.h': 'ciso646', 'stdbool.h': 'cstdbool', 'uchar.h': 'cuchar'
      };
      if (map[name]) name = map[name];
      headers.add(name);
    }
    return headers;
  }

  function stdSymbols(model) {
    const headers = includedHeaders(model);
    const list = [];
    const seen = new Set();
    const apiHeaders = headers.has('bits/stdc++.h') ? Object.keys(STL_API) : headers;
    for (const h of apiHeaders) {
      const api = STL_API[h];
      if (!api) continue;
      for (const entry of api) {
        const label = Array.isArray(entry) ? entry[0] : entry;
        if (seen.has(label)) continue;
        seen.add(label);
        list.push(Array.isArray(entry) ? entry : [label, '', '']);
      }
    }
    return list;
  }

  function inferMemberType(model, owner) {
    const text = model.getValue();
    const escapedOwner = owner.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const ownerRe = new RegExp('(?:^|,)\\s*(?:[*&]\\s*)*' + escapedOwner + '\\b');
    for (const type of STL_MEMBER_TYPES) {
      const escapedType = type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const declarationRe = new RegExp(
        '\\b(?:std\\s*::\\s*)?' + escapedType +
        '\\s*(?:<[^;{}()\\n]*>)?\\s+([^;\\n]+)',
        'g'
      );
      let match;
      while ((match = declarationRe.exec(text))) {
        if (ownerRe.test(match[1])) return type;
      }
    }
    return null;
  }

  function memberSuggestions(model, position, before) {
    const match = /([A-Za-z_]\w*)\s*(?:\.|->)\s*([A-Za-z_]\w*)?$/.exec(before);
    if (!match) return null;
    const type = inferMemberType(model, match[1]);
    const api = type ? STL_API[type] : null;
    if (!api) return null;
    const prefix = match[2] || '';
    const startColumn = position.column - prefix.length;
    const suggestions = [];
    const seen = new Set();
    for (const entry of api) {
      const label = Array.isArray(entry) ? entry[0] : entry;
      if (label === type || seen.has(label) || !label.startsWith(prefix)) continue;
      seen.add(label);
      const signature = Array.isArray(entry) ? entry[1] : '';
      const documentation = Array.isArray(entry) ? entry[2] : '';
      suggestions.push({
        label,
        kind: monaco.languages.CompletionItemKind.Method,
        insertText: label,
        detail: signature || 'std::' + type + ' 成员',
        documentation: documentation || '',
        range: new monaco.Range(
          position.lineNumber,
          startColumn,
          position.lineNumber,
          position.column
        ),
        sortText: '0' + label
      });
    }
    return suggestions;
  }

  function pushItem(list, label, kind, insertText, detail, doc, sortText) {
    list.push({
      label,
      kind,
      insertText,
      detail: detail || '',
      documentation: doc || '',
      sortText: sortText || '9' + label
    });
  }

  return monaco.languages.registerCompletionItemProvider('cpp', {
    triggerCharacters: ['<', '"', ':', '.'],
    provideCompletionItems(model, position) {
      window.__completionCalls = (window.__completionCalls || 0) + 1;
      // 片段（snippet）占位符编辑中不弹补全，避免 Tab 退出时误应用补全内容
      if (isInSnippet()) {
        console.log('[completion] blocked by snippet');
        return { suggestions: [] };
      }

      const lineText = model.getLineContent(position.lineNumber);
      const before = lineText.slice(0, position.column - 1);
      const word = model.getWordUntilPosition(position);
      const wordRange = new monaco.Range(
        position.lineNumber, word.startColumn,
        position.lineNumber, word.endColumn
      );
      const suggestions = [];
      const semanticReady = !!(isSemanticReady && isSemanticReady());

      // 1) #include <...> / "...": 头文件补全
      const incMatch = /^\s*#include\s*([<"])([\w./]*)$/.exec(before);
      if (incMatch) {
        const open = incMatch[1];
        const prefix = incMatch[2];
        const close = open === '<' ? '>' : '"';
        const startCol = position.column - prefix.length;
        for (const h of CPP_HEADERS) {
          if (!h.startsWith(prefix)) continue;
          suggestions.push({
            label: h,
            kind: monaco.languages.CompletionItemKind.Module,
            insertText: h + close,
            range: new monaco.Range(position.lineNumber, startCol, position.lineNumber, position.column),
            detail: '#include ' + open + h + close,
            sortText: '0' + h
          });
        }
        return { suggestions };
      }

      // 2) std:: 前缀：已包含头文件中的符号
      const stdMatch = /std::([A-Za-z_]\w*)?$/.exec(before);
      if (stdMatch && !semanticReady) {
        const prefix = stdMatch[1] || '';
        const range = prefix
          ? new monaco.Range(position.lineNumber, position.column - prefix.length, position.lineNumber, position.column)
          : wordRange;
        for (const [label, sig, doc] of stdSymbols(model)) {
          if (!label.startsWith(prefix)) continue;
          const isFunc = sig.includes('(');
          suggestions.push({
            label,
            kind: isFunc ? monaco.languages.CompletionItemKind.Function : monaco.languages.CompletionItemKind.Variable,
            insertText: label,
            detail: sig || 'std::' + label,
            documentation: doc || '',
            range,
            sortText: '1' + label
          });
        }
        return { suggestions };
      }

      // 3) STL 成员补全：根据变量声明推断容器类型，不依赖成员名此前出现过。
      if (!semanticReady) {
        const members = memberSuggestions(model, position, before);
        if (members) return { suggestions: members };
      }

      // 输入 >、<、: 等字符后（非 include / std:: 语境）不弹补全，避免误触 Enter 应用
      const lastChar = before.length > 0 ? before[before.length - 1] : '';
      if (lastChar === '>' || lastChar === '<' || lastChar === ':') {
        return { suggestions: [] };
      }

      const prefix = word.word;

      if (!semanticReady) {
        // 4) 关键字
        for (const kw of CPP_KEYWORDS) {
          if (!kw.startsWith(prefix)) continue;
          pushItem(suggestions, kw, monaco.languages.CompletionItemKind.Keyword, kw, '', 'C++ 关键字', '2' + kw);
        }

        // 5) 类型
        for (const t of CPP_TYPES) {
          if (!t.startsWith(prefix)) continue;
          pushItem(suggestions, t, monaco.languages.CompletionItemKind.TypeParameter, t, '', 'C++ 类型', '3' + t);
        }
      }

      // 6) 代码片段
      for (const s of SNIPPETS) {
        if (!s.label.startsWith(prefix)) continue;
        suggestions.push({
          label: s.label,
          kind: monaco.languages.CompletionItemKind.Snippet,
          insertText: s.insertText,
          insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
          documentation: s.doc,
          detail: s.doc,
          sortText: '0:' + s.label
        });
      }

      // clangd 正常时，内置提供器只保留竞赛片段；其他候选交给语义服务。
      if (semanticReady) return { suggestions };

      // 7) 已包含头文件中的 STL 函数/变量
      const stl = stdSymbols(model);
      for (const [label, sig, doc] of stl) {
        if (!label.startsWith(prefix)) continue;
        const isFunc = sig.includes('(');
        suggestions.push({
          label,
          kind: isFunc ? monaco.languages.CompletionItemKind.Function : monaco.languages.CompletionItemKind.Variable,
          insertText: label,
          detail: sig || 'std::' + label,
          documentation: doc || '',
          sortText: '5' + label
        });
      }

      // 8) 所有打开文件中的用户符号（函数/类型/变量）
      const seen = new Set(suggestions.map((s) => s.label));
      const userSymbols = new Map(); // label -> kind
      for (const m of monaco.editor.getModels()) {
        const sym = collectModelSymbols(m);
        for (const f of sym.funcs) {
          if (!seen.has(f) && !userSymbols.has(f)) userSymbols.set(f, monaco.languages.CompletionItemKind.Function);
        }
        for (const t of sym.types) {
          if (!seen.has(t) && !userSymbols.has(t)) userSymbols.set(t, monaco.languages.CompletionItemKind.Class);
        }
        for (const w of sym.words) {
          if (!seen.has(w) && !userSymbols.has(w) && !sym.funcs.has(w) && !sym.types.has(w)) {
            userSymbols.set(w, monaco.languages.CompletionItemKind.Variable);
          }
        }
      }
      let added = 0;
      for (const [label, kind] of userSymbols) {
        if (!label.startsWith(prefix)) continue;
        suggestions.push({
          label,
          kind,
          insertText: label,
          detail: kind === monaco.languages.CompletionItemKind.Function ? '用户函数' :
            kind === monaco.languages.CompletionItemKind.Class ? '用户类型' : '用户变量',
          sortText: '6' + label
        });
        if (++added >= MAX_WORD_SUGGESTIONS) break;
      }

      return { suggestions };
    }
  });
}
