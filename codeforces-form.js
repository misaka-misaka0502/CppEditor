'use strict';

// This function is serialized into the official submission page. It has no Node dependencies.
// Each step re-reads the controls, because Codeforces can rebuild the editor after a language change.
function operateSubmitForm(data) {
  const fail = error => ({ok:false,error});
  const wait = reason => ({ok:false,waiting:true,reason});
  if (location.origin !== data.origin || location.pathname.replace(/\/+$/, '') !== data.path ||
      (data.timeOrigin && performance.timeOrigin !== data.timeOrigin)) {
    return fail('提交页已跳转，未发送代码。请检查登录状态或重新打开题目。');
  }
  const form = document.querySelector('form.submit-form, form[action*="/submit"]');
  if (!form) return fail('提交表单已失效，请重新打开题目。');
  const problem = form.querySelector('[name="submittedProblemIndex"]');
  const language = form.querySelector('[name="programTypeId"]');
  const source = form.querySelector('textarea[name="source"], input[name="source"]');
  const button = form.querySelector('#singlePageSubmitButton') ||
    form.querySelector('input[type="submit"], button[type="submit"], button:not([type])');
  if (!problem || !language || !source || !button) return fail('官网提交表单缺少题号、语言、源码框或提交按钮。');
  const action = new URL(button.getAttribute('formaction') || form.getAttribute('action') || location.href,location.href);
  const method = button.getAttribute('formmethod') || form.getAttribute('method') || 'get';
  if (action.origin !== data.origin || !/^post$/i.test(method) ||
      (action.pathname.replace(/\/+$/, '') !== data.path && !/\/submitSource\/?$/i.test(action.pathname))) {
    return fail('官网提交地址与所选比赛不一致，已停止提交。');
  }
  const error = [...form.querySelectorAll('.error, .error__message, .alert-danger, .errorMessage')]
    .find(node => node.getClientRects().length && node.textContent.trim());
  const disabled = () => button.matches(':disabled') || button.getAttribute('aria-disabled') === 'true';
  if (data.step === 'select') {
    if (document.readyState === 'loading' || (window.jQuery && window.jQuery.isReady === false))
      return wait('正在等待提交页初始化');
    const choose = (field,value) => {
      if (field.matches(':disabled')) return false;
      if (field.options) {
        const option = Array.from(field.options).find(o => o.value === value && !o.matches(':disabled'));
        if (!option) return false;
      }
      const changed = field.value !== value;
      field.value = value;
      if (field.value !== value) return false;
      // A single change starts the site's asynchronous problem availability check.
      // Emitting both input and change on the select would start two competing checks.
      if (changed || (field === problem && disabled())) {
        field.dispatchEvent(new Event(field.options ? 'change' : 'input',{bubbles:true}));
      }
      return true;
    };
    if (!choose(problem,data.index)) return fail('本场提交页没有可选的题号 ' + data.index + '。');
    if (!choose(language,data.languageId)) return fail('本场提交页未提供所选语言。');
    return {ok:true};
  }

  if (error) return fail('官网提示：' + error.textContent.trim().replace(/\s+/g,' ').slice(0,250));
  if (problem.value !== data.index || language.value !== data.languageId)
    return fail('题号或语言在页面刷新后发生了变化，未发送代码。');
  if (disabled()) return wait('正在等待 Codeforces 确认该题可以提交');
  if (problem.matches(':disabled') || language.matches(':disabled') || source.matches(':disabled'))
    return fail('官网暂未允许提交该题的源码，请检查比赛状态。');
  const file = form.querySelector('input[type="file"][name="sourceFile"]');
  if (file && file.files?.length) return fail('页面还选有源文件，已停止提交以免混用两份代码。');
  const aceElement = form.querySelector('.ace_editor');
  const ace = aceElement?.env?.editor;
  if (aceElement && aceElement.getClientRects().length &&
      (!ace || typeof ace.setValue !== 'function' || typeof ace.getValue !== 'function' || ace.getReadOnly?.()))
    return wait('正在等待官网源码编辑器就绪');
  if (data.step === 'ready') return {ok:true,enabled:true,ace:!!ace};

  const normalize = str => String(str).replace(/\r\n?/g,'\n');
  if (!data.code?.trim()) return fail('源码不能为空。');
  const matches = () => normalize(source.value) === normalize(data.code) &&
    (!ace || normalize(ace.getValue()) === normalize(data.code));
  if (data.step === 'fill') {
    if (ace) ace.setValue(data.code,-1);
    source.value = data.code;
    source.dispatchEvent(new Event('input',{bubbles:true}));
    if (!matches()) return fail('官网源码编辑器与当前代码不一致，已停止提交。');
    return {ok:true};
  }
  if (data.step !== 'click') return fail('未知的表单操作。');
  if (!matches()) return fail('官网在提交前重置了源码，未发送代码。');
  if (!form.checkValidity()) return fail('官网表单尚未填完整，请检查题号和语言。');
  if (disabled()) return wait('正在等待提交按钮恢复可用');
  // Never enable a disabled button or bypass site validation. Never retry a click.
  button.click();
  return {ok:true,clicked:true};
}

module.exports = {operateSubmitForm};
