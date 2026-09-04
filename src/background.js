'use strict';

(function () {
  const AREAS = ['editor', 'fullscreen', 'sidebar', 'auxiliarybar', 'panel'];
  const AREA_META = {
    editor: { label: '编辑器', layer: 'background-editor' },
    fullscreen: { label: '全窗口', layer: 'background-fullscreen' },
    sidebar: { label: '侧边栏', layer: 'background-sidebar' },
    auxiliarybar: { label: '活动栏', layer: 'background-auxiliarybar' },
    panel: { label: '底部面板', layer: 'background-panel' }
  };

  const controller = {
    payload: null,
    indexes: Object.fromEntries(AREAS.map((area) => [area, -1])),
    timers: new Map(),
    paused: false,
    modalOpen: false
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function toast(message, kind) {
    if (typeof window.__showToast === 'function') {
      window.__showToast(message, kind || 'info');
      return;
    }
    const host = document.getElementById('toast-host');
    if (!host) return;
    const item = document.createElement('div');
    item.className = 'toast ' + (kind || 'info');
    item.textContent = message;
    host.appendChild(item);
    setTimeout(() => {
      item.classList.add('out');
      setTimeout(() => item.remove(), 260);
    }, 2600);
  }

  function cssName(name) {
    return String(name).includes('-')
      ? String(name).toLowerCase()
      : String(name).replace(/[A-Z]/g, (letter) => '-' + letter.toLowerCase());
  }

  function applyStyleObject(element, style) {
    if (!style || typeof style !== 'object' || Array.isArray(style)) return;
    for (const [name, value] of Object.entries(style)) {
      const property = cssName(name);
      if (!property || ['pointer-events', 'z-index'].includes(property)) continue;
      element.style.setProperty(property, String(value));
    }
  }

  function imageAt(area) {
    const images = controller.payload && controller.payload.resolved
      ? controller.payload.resolved[area] || []
      : [];
    if (!images.length) return null;
    let index = controller.indexes[area];
    if (index < 0 || index >= images.length) index = 0;
    controller.indexes[area] = index;
    return { image: images[index], index, count: images.length };
  }

  function sectionEnabled(area) {
    const settings = controller.payload && controller.payload.settings;
    const section = settings && settings[area];
    const images = controller.payload && controller.payload.resolved && controller.payload.resolved[area];
    return Boolean(settings && settings.enabled && section && section.enabled !== false && images && images.length);
  }

  function renderArea(area) {
    const meta = AREA_META[area];
    const layer = document.getElementById(meta.layer);
    if (!layer) return;
    layer.removeAttribute('style');
    layer.className = 'cpp-background-layer';
    document.body.classList.toggle('cpp-bg-' + area + '-active', sectionEnabled(area));
    if (!sectionEnabled(area)) return;

    const section = controller.payload.settings[area];
    const current = imageAt(area);
    if (!current) return;
    layer.classList.add('active');
    layer.dataset.index = String(current.index);
    layer.dataset.count = String(current.count);
    layer.dataset.source = current.image.path || current.image.source || '';

    if (area === 'editor') {
      layer.classList.add(section.useFront === false ? 'cpp-bg-back' : 'cpp-bg-front');
      applyStyleObject(layer, section.style || {});
    } else {
      layer.style.opacity = String(section.opacity);
      layer.style.backgroundSize = section.size || 'cover';
      layer.style.backgroundPosition = section.position || 'center';
      layer.style.backgroundRepeat = section.repeat || 'no-repeat';
      if (Number(section.blur) > 0) {
        layer.style.filter = 'blur(' + Number(section.blur) + 'px)';
        layer.style.inset = '-' + Math.ceil(Number(section.blur) * 1.5) + 'px';
      }
    }
    applyStyleObject(layer, section.styles && section.styles[current.index]);
    layer.style.backgroundImage = 'url(' + JSON.stringify(current.image.url) + ')';
  }

  function stopTimers() {
    for (const timer of controller.timers.values()) clearInterval(timer);
    controller.timers.clear();
  }

  function startTimers() {
    stopTimers();
    if (controller.paused || !controller.payload || !controller.payload.settings.enabled) return;
    for (const area of AREAS) {
      const section = controller.payload.settings[area];
      const images = controller.payload.resolved[area] || [];
      const interval = Number(section.interval) || 0;
      if (section.enabled !== false && images.length > 1 && interval > 0) {
        controller.timers.set(area, setInterval(() => next(area), interval * 1000));
      }
    }
  }

  function chooseNextIndex(area) {
    const images = controller.payload.resolved[area] || [];
    if (!images.length) return -1;
    const section = controller.payload.settings[area];
    const current = controller.indexes[area] < 0 ? 0 : controller.indexes[area];
    if (!section.random || images.length === 1) return (current + 1) % images.length;
    let nextIndex = current;
    while (nextIndex === current) nextIndex = Math.floor(Math.random() * images.length);
    return nextIndex;
  }

  function next(area) {
    if (!controller.payload) return;
    const targets = area ? [area] : AREAS;
    for (const target of targets) {
      if (!sectionEnabled(target)) continue;
      controller.indexes[target] = chooseNextIndex(target);
      renderArea(target);
    }
    updateQuickMenu();
  }

  function applyPayload(payload, options) {
    if (!payload || !payload.settings || !payload.resolved) return;
    const keepIndexes = options && options.keepIndexes;
    controller.payload = payload;
    if (!keepIndexes) {
      for (const area of AREAS) {
        const images = payload.resolved[area] || [];
        controller.indexes[area] = payload.settings[area].random && images.length
          ? Math.floor(Math.random() * images.length)
          : -1;
      }
    }
    document.body.classList.toggle('cpp-background-enabled', payload.settings.enabled !== false);
    for (const area of AREAS) renderArea(area);
    startTimers();
    updateQuickMenu();
  }

  async function reload() {
    const payload = await window.editorAPI.getBackgroundSettings();
    applyPayload(payload);
    return payload;
  }

  async function setEnabled(enabled) {
    if (!controller.payload) await reload();
    const settings = clone(controller.payload.settings);
    settings.enabled = Boolean(enabled);
    const payload = await window.editorAPI.setBackgroundSettings(settings);
    applyPayload(payload, { keepIndexes: true });
    toast(settings.enabled ? '背景已启用' : '背景已禁用', 'ok');
  }

  async function toggle() {
    if (!controller.payload) await reload();
    return setEnabled(controller.payload.settings.enabled === false);
  }

  function togglePaused() {
    controller.paused = !controller.paused;
    startTimers();
    updateQuickMenu();
    toast(controller.paused ? '背景轮播已暂停' : '背景轮播已继续', 'ok');
  }

  function updateQuickMenu() {
    const enabled = Boolean(controller.payload && controller.payload.settings.enabled);
    const status = document.getElementById('sb-background');
    if (status) {
      status.classList.toggle('active', enabled);
      status.textContent = enabled ? '▧ 背景' : '▧ 背景（关）';
    }
    const menu = document.getElementById('background-quick-menu');
    if (!menu) return;
    const toggleButton = menu.querySelector('[data-background-command="toggle"]');
    const pauseButton = menu.querySelector('[data-background-command="pause"]');
    if (toggleButton) toggleButton.textContent = enabled ? '禁用背景' : '启用背景';
    if (pauseButton) pauseButton.textContent = controller.paused ? '继续轮播' : '暂停轮播';
  }

  function showQuickMenu() {
    const button = document.getElementById('sb-background');
    const menu = document.getElementById('background-quick-menu');
    if (!button || !menu) return;
    updateQuickMenu();
    const rect = button.getBoundingClientRect();
    menu.style.right = Math.max(8, window.innerWidth - rect.right) + 'px';
    menu.style.bottom = Math.max(28, window.innerHeight - rect.top + 3) + 'px';
    menu.classList.toggle('hidden');
  }

  function hideQuickMenu() {
    const menu = document.getElementById('background-quick-menu');
    if (menu) menu.classList.add('hidden');
  }

  function parseJsonObject(value, fallback, label) {
    const text = String(value || '').trim();
    if (!text) return fallback;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(label + '不是有效 JSON：' + error.message);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(label + '必须是 JSON 对象');
    }
    return parsed;
  }

  function parseJsonArray(value, fallback, label) {
    const text = String(value || '').trim();
    if (!text) return fallback;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (error) {
      throw new Error(label + '不是有效 JSON：' + error.message);
    }
    if (!Array.isArray(parsed)) throw new Error(label + '必须是 JSON 数组');
    return parsed;
  }

  function field(label, control, className) {
    const row = document.createElement('label');
    row.className = 'background-field ' + (className || '');
    const title = document.createElement('span');
    title.className = 'background-field-label';
    title.textContent = label;
    row.append(title, control);
    return row;
  }

  function input(type, value) {
    const element = document.createElement('input');
    element.type = type;
    if (type === 'checkbox') element.checked = Boolean(value);
    else element.value = value === undefined || value === null ? '' : String(value);
    return element;
  }

  function button(label, title, handler, kind) {
    const element = document.createElement('button');
    element.type = 'button';
    element.textContent = label;
    element.title = title || label;
    if (kind) element.className = kind;
    element.addEventListener('click', handler);
    return element;
  }

  async function openSettings() {
    if (controller.modalOpen) return;
    if (!controller.payload) await reload();
    controller.modalOpen = true;
    hideQuickMenu();

    const original = controller.payload;
    const draft = clone(original.settings);
    let activeArea = 'editor';
    let previewTimer = null;
    let previewSequence = 0;
    let lastPreview = original;
    let refreshGallery = () => {};
    const advancedOpen = Object.fromEntries(AREAS.map((area) => [area, false]));
    const root = document.getElementById('modal-root');
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay background-settings-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'modal-dialog background-settings-dialog';

    const header = document.createElement('div');
    header.className = 'background-settings-head';
    const heading = document.createElement('h3');
    heading.textContent = '背景设置';
    const globalSwitch = input('checkbox', draft.enabled);
    globalSwitch.id = 'background-enabled';
    globalSwitch.addEventListener('change', () => {
      draft.enabled = globalSwitch.checked;
      queuePreview();
    });
    const globalLabel = field('启用背景', globalSwitch, 'background-switch');
    header.append(heading, globalLabel);

    const tabs = document.createElement('div');
    tabs.className = 'background-area-tabs';
    for (const area of AREAS) {
      const tab = button(AREA_META[area].label, AREA_META[area].label + '背景', () => {
        activeArea = area;
        renderForm();
      });
      tab.dataset.area = area;
      tabs.appendChild(tab);
    }

    const preview = document.createElement('div');
    preview.className = 'background-preview-strip';
    const previewImage = document.createElement('div');
    previewImage.className = 'background-preview-image';
    const previewText = document.createElement('span');
    previewText.textContent = '未设置图片';
    preview.append(previewImage, previewText);

    const form = document.createElement('div');
    form.className = 'background-settings-form';
    const error = document.createElement('div');
    error.className = 'background-settings-error hidden';

    const footer = document.createElement('div');
    footer.className = 'modal-btns background-settings-actions';
    const nextButton = button('下一张', '立即切换下一张背景', () => {
      next(activeArea);
      updatePreview();
    });
    const cancelButton = button('取消', '放弃修改', closeCancel);
    const saveButton = button('保存', '保存并应用背景设置', save, 'primary');
    footer.append(nextButton, cancelButton, saveButton);
    dialog.append(header, tabs, preview, form, error, footer);
    overlay.appendChild(dialog);
    root.appendChild(overlay);

    function showError(message) {
      error.textContent = message || '';
      error.classList.toggle('hidden', !message);
    }

    function queuePreview() {
      clearTimeout(previewTimer);
      const sequence = ++previewSequence;
      previewTimer = setTimeout(async () => {
        try {
          showError('');
          const previewPayload = await window.editorAPI.previewBackgroundSettings(draft);
          if (sequence !== previewSequence) return;
          lastPreview = previewPayload;
          applyPayload(lastPreview, { keepIndexes: true });
          updatePreview();
          if (lastPreview.errors && lastPreview.errors.length) {
            showError(lastPreview.errors.slice(0, 3).map((item) =>
              AREA_META[item.area].label + '：' + item.source + '（' + item.message + '）'
            ).join('\n'));
          }
        } catch (previewError) {
          showError(previewError.message || String(previewError));
        }
      }, 180);
    }

    function updatePreview() {
      const images = lastPreview && lastPreview.resolved ? lastPreview.resolved[activeArea] || [] : [];
      const index = Math.max(0, Math.min(controller.indexes[activeArea], images.length - 1));
      if (!images.length) {
        previewImage.style.backgroundImage = '';
        previewText.textContent = '未设置图片';
        refreshGallery();
        return;
      }
      previewImage.style.backgroundImage = 'url(' + JSON.stringify(images[index].url) + ')';
      previewText.textContent = images[index].name + '  ·  ' + (index + 1) + ' / ' + images.length;
      refreshGallery();
    }

    function renderForm() {
      for (const tab of tabs.children) tab.classList.toggle('active', tab.dataset.area === activeArea);
      form.replaceChildren();
      const area = activeArea;
      const section = draft[area];

      const topRow = document.createElement('div');
      topRow.className = 'background-section-toolbar';
      const sectionEnabled = input('checkbox', section.enabled !== false);
      sectionEnabled.addEventListener('change', () => {
        section.enabled = sectionEnabled.checked;
        queuePreview();
      });
      topRow.appendChild(field('启用此区域', sectionEnabled, 'background-switch'));
      form.appendChild(topRow);

      const picker = document.createElement('section');
      picker.className = 'background-picker';
      const pickerHead = document.createElement('div');
      pickerHead.className = 'background-picker-head';
      const pickerTitle = document.createElement('div');
      pickerTitle.className = 'background-picker-title';
      pickerTitle.textContent = '背景图片';
      const sourceActions = document.createElement('div');
      sourceActions.className = 'background-source-actions';
      const chooseButton = button('选择图片…', '打开文件夹并选择一张或多张图片', chooseImages, 'background-primary');
      const folderButton = button('导入文件夹…', '导入文件夹内的全部图片', chooseFolder);
      const clearButton = button('清空', '移除此区域的全部背景图片', () => {
        section.images = [];
        sources.value = '';
        refreshGallery();
        queuePreview();
      });
      sourceActions.append(chooseButton, folderButton, clearButton);
      pickerHead.append(pickerTitle, sourceActions);

      const gallery = document.createElement('div');
      gallery.className = 'background-gallery';
      picker.append(pickerHead, gallery);
      form.appendChild(picker);

      const sources = document.createElement('textarea');
      sources.className = 'background-source-list';
      sources.spellcheck = false;
      sources.placeholder = '每行一个 HTTPS URL、Data URL、本地文件或文件夹';
      sources.value = (section.images || []).join('\n');

      function addSources(items) {
        const existing = new Set(section.images.map((item) => item.toLocaleLowerCase()));
        for (const item of items || []) {
          if (!item || existing.has(item.toLocaleLowerCase())) continue;
          section.images.push(item);
          existing.add(item.toLocaleLowerCase());
        }
        sources.value = section.images.join('\n');
        refreshGallery();
        queuePreview();
      }

      async function chooseImages() {
        const paths = await window.editorAPI.pickBackgroundImages();
        if (paths && paths.length) addSources(paths);
      }

      async function chooseFolder() {
        const folder = await window.editorAPI.pickBackgroundFolder();
        if (folder) addSources([folder]);
      }

      function sourceLabel(source, resolved) {
        if (/^data:/i.test(source)) return 'Data URL';
        if (resolved && resolved.length === 1) return resolved[0].name;
        const clean = source.replace(/[\\/]+$/, '');
        const name = clean.split(/[\\/]/).pop() || clean;
        return resolved && resolved.length > 1 ? name + ' · ' + resolved.length + ' 张' : name;
      }

      function moveSource(index, offset) {
        const target = index + offset;
        if (target < 0 || target >= section.images.length) return;
        const [source] = section.images.splice(index, 1);
        section.images.splice(target, 0, source);
        sources.value = section.images.join('\n');
        refreshGallery();
        queuePreview();
      }

      function renderSourceCards() {
        gallery.replaceChildren();
        clearButton.disabled = section.images.length === 0;
        if (!section.images.length) {
          const empty = document.createElement('div');
          empty.className = 'background-gallery-empty';
          const emptyText = document.createElement('span');
          emptyText.textContent = '尚未选择图片';
          empty.append(emptyText, button('选择图片…', '打开系统文件选择器', chooseImages, 'background-primary'));
          gallery.appendChild(empty);
          return;
        }

        const resolvedImages = lastPreview && lastPreview.resolved ? lastPreview.resolved[area] || [] : [];
        const currentIndex = Math.max(0, controller.indexes[area]);
        for (let sourceIndex = 0; sourceIndex < section.images.length; sourceIndex++) {
          const source = section.images[sourceIndex];
          const matches = resolvedImages.filter((item) => item.source === source);
          const first = matches[0];
          const resolvedIndex = first ? resolvedImages.indexOf(first) : -1;
          const card = document.createElement('div');
          card.className = 'background-source-card';
          if (resolvedIndex >= 0 && matches.includes(resolvedImages[currentIndex])) card.classList.add('selected');
          card.tabIndex = 0;
          card.title = source;
          const thumb = document.createElement('div');
          thumb.className = 'background-source-thumb';
          if (first) thumb.style.backgroundImage = 'url(' + JSON.stringify(first.url) + ')';
          else thumb.classList.add('missing');
          const name = document.createElement('div');
          name.className = 'background-source-name';
          name.textContent = sourceLabel(source, matches);
          const controls = document.createElement('div');
          controls.className = 'background-source-card-actions';
          const left = button('←', '向前移动', (event) => {
            event.stopPropagation();
            moveSource(sourceIndex, -1);
          });
          left.disabled = sourceIndex === 0;
          const right = button('→', '向后移动', (event) => {
            event.stopPropagation();
            moveSource(sourceIndex, 1);
          });
          right.disabled = sourceIndex === section.images.length - 1;
          const remove = button('×', '移除图片', (event) => {
            event.stopPropagation();
            section.images.splice(sourceIndex, 1);
            sources.value = section.images.join('\n');
            refreshGallery();
            queuePreview();
          });
          controls.append(left, right, remove);
          card.append(thumb, name, controls);
          const selectCard = () => {
            if (resolvedIndex < 0) return;
            controller.indexes[area] = resolvedIndex;
            renderArea(area);
            updatePreview();
          };
          card.addEventListener('click', selectCard);
          card.addEventListener('keydown', (event) => {
            if (event.target !== card) return;
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              selectCard();
            }
          });
          gallery.appendChild(card);
        }
      }
      refreshGallery = renderSourceCards;
      renderSourceCards();

      const grid = document.createElement('div');
      grid.className = 'background-field-grid';
      const visual = area === 'editor' ? section.style : section;

      function setVisual(name, value) {
        if (area === 'editor') section.style[name] = value;
        else section[name] = value;
        syncAdvancedJson();
        queuePreview();
      }

      function makeSelect(value, choices) {
        const select = document.createElement('select');
        if (!choices.some((choice) => choice[0] === value) && value) choices = [[value, '自定义：' + value], ...choices];
        for (const [choiceValue, label] of choices) {
          const option = document.createElement('option');
          option.value = choiceValue;
          option.textContent = label;
          option.selected = choiceValue === value;
          select.appendChild(option);
        }
        return select;
      }

      const opacityName = 'opacity';
      const opacityCurrent = Number(visual[opacityName]);
      const opacity = input('range', Number.isFinite(opacityCurrent) ? opacityCurrent : (area === 'editor' ? 0.6 : 0.1));
      opacity.min = '0';
      opacity.max = '1';
      opacity.step = '0.01';
      const opacityWrap = document.createElement('div');
      opacityWrap.className = 'background-range';
      const opacityValue = document.createElement('output');
      opacityValue.textContent = Number(opacity.value).toFixed(2);
      opacity.addEventListener('input', () => {
        opacityValue.textContent = Number(opacity.value).toFixed(2);
        setVisual(opacityName, Number(opacity.value));
      });
      opacityWrap.append(opacity, opacityValue);
      grid.appendChild(field('透明度', opacityWrap));

      const sizeName = area === 'editor' ? 'background-size' : 'size';
      const size = makeSelect(visual[sizeName] || (area === 'editor' ? 'auto' : 'cover'), [
        ['cover', '铺满'], ['contain', '完整显示'], ['auto', '原始尺寸'], ['100% 100%', '拉伸']
      ]);
      size.addEventListener('change', () => setVisual(sizeName, size.value));
      grid.appendChild(field('图片尺寸', size));

      const positionName = area === 'editor' ? 'background-position' : 'position';
      const position = makeSelect(visual[positionName] || 'center', [
        ['center', '居中'], ['left top', '左上'], ['right top', '右上'],
        ['left bottom', '左下'], ['right bottom', '右下'], ['100% 100%', '右下（百分比）']
      ]);
      position.addEventListener('change', () => setVisual(positionName, position.value));
      grid.appendChild(field('图片位置', position));

      const repeatName = area === 'editor' ? 'background-repeat' : 'repeat';
      const repeat = makeSelect(visual[repeatName] || 'no-repeat', [
        ['no-repeat', '不重复'], ['repeat', '平铺'], ['repeat-x', '横向平铺'], ['repeat-y', '纵向平铺'],
        ['space', '等距平铺'], ['round', '缩放平铺']
      ]);
      repeat.addEventListener('change', () => setVisual(repeatName, repeat.value));
      grid.appendChild(field('重复方式', repeat));

      if (area === 'editor') {
        const front = input('checkbox', section.useFront !== false);
        front.addEventListener('change', () => {
          section.useFront = front.checked;
          queuePreview();
        });
        grid.appendChild(field('显示在代码上方', front, 'background-switch'));
      } else {
        const blur = input('range', section.blur || 0);
        blur.min = '0';
        blur.max = '40';
        blur.step = '1';
        const blurWrap = document.createElement('div');
        blurWrap.className = 'background-range';
        const blurValue = document.createElement('output');
        blurValue.textContent = (Number(section.blur) || 0) + 'px';
        blur.addEventListener('input', () => {
          section.blur = Number(blur.value) || 0;
          blurValue.textContent = section.blur + 'px';
          queuePreview();
        });
        blurWrap.append(blur, blurValue);
        grid.appendChild(field('模糊', blurWrap));
      }

      const interval = input('number', section.interval || 0);
      interval.min = '0';
      interval.step = '0.1';
      interval.addEventListener('input', () => {
        section.interval = Math.max(0, Number(interval.value) || 0);
        queuePreview();
      });
      grid.appendChild(field('轮播间隔（秒）', interval));

      const random = input('checkbox', section.random === true);
      random.addEventListener('change', () => { section.random = random.checked; queuePreview(); });
      grid.appendChild(field('随机顺序', random, 'background-switch'));
      form.appendChild(grid);

      const advanced = document.createElement('details');
      advanced.className = 'background-advanced';
      advanced.open = advancedOpen[area];
      advanced.addEventListener('toggle', () => { advancedOpen[area] = advanced.open; });
      const summary = document.createElement('summary');
      summary.textContent = '高级设置';
      const advancedBody = document.createElement('div');
      advancedBody.className = 'background-advanced-body';

      sources.addEventListener('change', () => {
        section.images = sources.value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
        refreshGallery();
        queuePreview();
      });
      advancedBody.appendChild(field('链接和路径', sources));

      let commonStyle = null;
      function syncAdvancedJson() {
        if (commonStyle && document.activeElement !== commonStyle) {
          commonStyle.value = JSON.stringify(section.style || {}, null, 2);
        }
      }
      if (area === 'editor') {
        commonStyle = document.createElement('textarea');
        commonStyle.className = 'background-json-editor';
        commonStyle.spellcheck = false;
        commonStyle.value = JSON.stringify(section.style || {}, null, 2);
        commonStyle.addEventListener('change', () => {
          try {
            section.style = parseJsonObject(commonStyle.value, {}, '通用 CSS');
            showError('');
            queuePreview();
            renderForm();
          } catch (jsonError) {
            showError(jsonError.message);
          }
        });
        advancedBody.appendChild(field('通用 CSS（JSON）', commonStyle));
      }

      const styles = document.createElement('textarea');
      styles.className = 'background-json-editor';
      styles.spellcheck = false;
      styles.value = JSON.stringify(section.styles || [], null, 2);
      styles.addEventListener('change', () => {
        try {
          section.styles = parseJsonArray(styles.value, [], '逐图 CSS');
          showError('');
          queuePreview();
        } catch (jsonError) {
          showError(jsonError.message);
        }
      });
      advancedBody.appendChild(field('逐图 CSS（JSON 数组）', styles));
      advanced.append(summary, advancedBody);
      form.appendChild(advanced);
      updatePreview();
    }

    async function save() {
      clearTimeout(previewTimer);
      previewSequence++;
      try {
        const payload = await window.editorAPI.setBackgroundSettings(draft);
        applyPayload(payload);
        cleanup();
        const imageCount = AREAS.reduce((sum, area) => sum + (payload.resolved[area] || []).length, 0);
        toast('背景设置已保存' + (imageCount ? '（' + imageCount + ' 张图片）' : ''), 'ok');
      } catch (saveError) {
        showError(saveError.message || String(saveError));
      }
    }

    function closeCancel() {
      clearTimeout(previewTimer);
      previewSequence++;
      applyPayload(original);
      cleanup();
    }

    function cleanup() {
      controller.modalOpen = false;
      overlay.remove();
    }

    overlay.addEventListener('mousedown', (event) => {
      if (event.target === overlay) closeCancel();
    });
    overlay.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') closeCancel();
    });
    renderForm();
    queuePreview();
  }

  function wire() {
    const status = document.getElementById('sb-background');
    if (status) status.addEventListener('click', (event) => {
      event.stopPropagation();
      showQuickMenu();
    });
    const menu = document.getElementById('background-quick-menu');
    if (menu) {
      menu.addEventListener('click', (event) => {
        const command = event.target.closest('[data-background-command]');
        if (!command) return;
        hideQuickMenu();
        const name = command.dataset.backgroundCommand;
        if (name === 'settings') openSettings();
        else if (name === 'toggle') toggle();
        else if (name === 'next') next();
        else if (name === 'pause') togglePaused();
      });
    }
    document.addEventListener('click', (event) => {
      if (!event.target.closest('#background-quick-menu') && !event.target.closest('#sb-background')) hideQuickMenu();
    });
    reload().catch((error) => toast('读取背景设置失败：' + error.message, 'error'));
  }

  window.CppBackground = {
    init: wire,
    reload,
    applyPayload,
    openSettings,
    toggle,
    setEnabled,
    next,
    togglePaused,
    getState: () => ({
      settings: controller.payload ? clone(controller.payload.settings) : null,
      resolved: controller.payload ? clone(controller.payload.resolved) : null,
      indexes: { ...controller.indexes },
      paused: controller.paused,
      timers: controller.timers.size
    })
  };

  const sizeList = document.createElement('datalist');
  sizeList.id = 'background-size-options';
  for (const value of ['cover', 'contain', 'auto', '100% 100%']) {
    const option = document.createElement('option');
    option.value = value;
    sizeList.appendChild(option);
  }
  const positionList = document.createElement('datalist');
  positionList.id = 'background-position-options';
  for (const value of ['center', 'left top', 'right top', 'left bottom', 'right bottom', '100% 100%']) {
    const option = document.createElement('option');
    option.value = value;
    positionList.appendChild(option);
  }
  document.body.append(sizeList, positionList);
  wire();
})();
