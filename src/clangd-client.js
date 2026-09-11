'use strict';

(function () {
  const LSP_COMPLETION_KIND = [
    null,
    'Text',
    'Method',
    'Function',
    'Constructor',
    'Field',
    'Variable',
    'Class',
    'Interface',
    'Module',
    'Property',
    'Unit',
    'Value',
    'Enum',
    'Keyword',
    'Snippet',
    'Color',
    'File',
    'Reference',
    'Folder',
    'EnumMember',
    'Constant',
    'Struct',
    'Event',
    'Operator',
    'TypeParameter'
  ];

  function cppModel(model) {
    return !!(
      model &&
      !model.isDisposed() &&
      model.getLanguageId() === 'cpp' &&
      model.uri
    );
  }

  function lspPosition(position) {
    return {
      line: Math.max(0, position.lineNumber - 1),
      character: Math.max(0, position.column - 1)
    };
  }

  function monacoRange(monaco, range) {
    if (!range || !range.start || !range.end) return null;
    return new monaco.Range(
      range.start.line + 1,
      range.start.character + 1,
      range.end.line + 1,
      range.end.character + 1
    );
  }

  function markdown(value) {
    if (!value) return undefined;
    if (typeof value === 'string') return { value };
    if (typeof value.value === 'string') return { value: value.value };
    return undefined;
  }

  function hoverContents(contents) {
    if (!contents) return [];
    const list = Array.isArray(contents) ? contents : [contents];
    const result = [];
    for (const item of list) {
      if (typeof item === 'string') result.push({ value: item });
      else if (item && typeof item.value === 'string' && item.language) {
        result.push({ value: '```' + item.language + '\n' + item.value + '\n```' });
      } else if (item && typeof item.value === 'string') {
        result.push({ value: item.value });
      }
    }
    return result;
  }

  function completionKind(monaco, kind) {
    const key = LSP_COMPLETION_KIND[kind] || 'Text';
    return monaco.languages.CompletionItemKind[key] ?? monaco.languages.CompletionItemKind.Text;
  }

  function triggerKind(monaco, context) {
    if (!context) return 1;
    if (context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerCharacter) return 2;
    if (context.triggerKind === monaco.languages.CompletionTriggerKind.TriggerForIncompleteCompletions) return 3;
    return 1;
  }

  function diagnosticSeverity(monaco, value) {
    if (value === 1) return monaco.MarkerSeverity.Error;
    if (value === 2) return monaco.MarkerSeverity.Warning;
    if (value === 3) return monaco.MarkerSeverity.Info;
    return monaco.MarkerSeverity.Hint;
  }

  function locationFromLsp(monaco, location, resolveUri) {
    if (!location) return null;
    const uri = location.uri || location.targetUri;
    const range = location.range || location.targetSelectionRange || location.targetRange;
    if (!uri || !range) return null;
    return {
      uri: resolveUri ? resolveUri(uri) : monaco.Uri.parse(uri),
      range: monacoRange(monaco, range)
    };
  }

  function initClangdClient(monaco, options) {
    const api = options.api;
    const records = new Map();
    let currentStatus = { state: 'idle', message: '等待打开 C++ 文件', version: '', path: null };
    const disposables = [];

    function setStatus(status) {
      currentStatus = status || currentStatus;
      if (typeof options.onStatus === 'function') options.onStatus(currentStatus);
    }

    function modelKey(model) {
      return model.uri.toString();
    }

    function languageUriOf(model) {
      if (model.uri.scheme === 'file') return model.uri.toString();
      const safeId = String(model.id || model.uri.path || 'untitled').replace(/[^A-Za-z0-9_.-]/g, '_');
      const scratchDirectory = String(options.scratchDirectory || '').replace(/[\\/]+$/, '');
      const separator = scratchDirectory.includes('\\') ? '\\' : '/';
      return monaco.Uri.file(
        scratchDirectory + separator + 'CppEditor-unsaved-' + safeId + '.cpp'
      ).toString();
    }

    function recordForModel(model) {
      return records.get(modelKey(model));
    }

    function comparableUri(value) {
      try {
        const uri = typeof value === 'string' ? monaco.Uri.parse(value) : value;
        if (uri && uri.scheme === 'file') {
          return 'file:' + String(uri.fsPath || '').replace(/\//g, '\\').toLowerCase();
        }
        return uri ? uri.toString() : String(value || '');
      } catch {
        return String(value || '');
      }
    }

    function sameLanguageUri(left, right) {
      return comparableUri(left) === comparableUri(right);
    }

    function resolveLanguageUri(uri) {
      for (const record of records.values()) {
        if (sameLanguageUri(record.uri, uri) && record.model && !record.model.isDisposed()) {
          return record.model.uri;
        }
      }
      return monaco.Uri.parse(uri);
    }

    async function openModel(model) {
      if (!cppModel(model)) return false;
      const key = modelKey(model);
      const uri = languageUriOf(model);
      let record = records.get(key);
      if (record && record.model === model) {
        await record.openingPromise;
        return true;
      }
      if (record) closeRecord(record);
      const initialVersion = model.getVersionId();
      record = {
        key,
        uri,
        model,
        lastSentVersion: 0,
        parsedVersion: 0,
        openingPromise: null,
        timer: null,
        changeDisposable: null,
        disposeDisposable: null
      };
      records.set(key, record);
      record.changeDisposable = model.onDidChangeContent(() => {
        clearTimeout(record.timer);
        record.timer = setTimeout(() => flushModel(model), 75);
      });
      record.disposeDisposable = model.onWillDispose(() => closeRecord(record));
      record.openingPromise = Promise.resolve(api.languageOpenDocument({
        uri,
        version: initialVersion,
        text: model.getValue()
      })).then(() => {
        if (records.get(key) === record) record.lastSentVersion = initialVersion;
      });
      await record.openingPromise;
      return true;
    }

    function closeRecord(record) {
      if (!record || records.get(record.key) !== record) return;
      records.delete(record.key);
      clearTimeout(record.timer);
      if (record.changeDisposable) record.changeDisposable.dispose();
      if (record.disposeDisposable) record.disposeDisposable.dispose();
      api.languageCloseDocument(record.uri);
    }

    async function flushModel(model) {
      if (!cppModel(model)) return false;
      await openModel(model);
      const record = recordForModel(model);
      if (!record) return false;
      clearTimeout(record.timer);
      record.timer = null;
      const version = model.getVersionId();
      if (record.lastSentVersion === version) return true;
      await api.languageChangeDocument({
        uri: record.uri,
        version,
        text: model.getValue()
      });
      record.lastSentVersion = version;
      return true;
    }

    async function saveModel(model) {
      if (!cppModel(model)) return false;
      await flushModel(model);
      const record = recordForModel(model);
      if (!record) return false;
      await api.languageSaveDocument({ uri: record.uri });
      return true;
    }

    async function requestForModel(model, method, params, timeoutMs) {
      if (!cppModel(model)) return null;
      if (currentStatus.state === 'disabled' || currentStatus.state === 'unavailable') {
        return null;
      }
      try {
        await flushModel(model);
        const record = recordForModel(model);
        if (!record) return null;
        if (params && params.textDocument) params.textDocument.uri = record.uri;
        return await api.languageRequest(method, params, timeoutMs);
      } catch (error) {
        console.debug('[clangd] ' + method + ' unavailable:', error && error.message ? error.message : error);
        return null;
      }
    }

    function mapTextEdit(edit) {
      if (!edit) return null;
      const range = edit.range || edit.replace || edit.insert;
      if (!range || typeof edit.newText !== 'string') return null;
      return { range: monacoRange(monaco, range), text: edit.newText };
    }

    function mapCompletionItem(model, position, item) {
      const textEdit = item.textEdit;
      const editRange = textEdit && (textEdit.range || textEdit.replace || textEdit.insert);
      const fallbackWord = model.getWordUntilPosition(position);
      const fallbackRange = new monaco.Range(
        position.lineNumber,
        fallbackWord.startColumn,
        position.lineNumber,
        fallbackWord.endColumn
      );
      let insertText = textEdit && typeof textEdit.newText === 'string'
        ? textEdit.newText
        : typeof item.insertText === 'string'
          ? item.insertText
          : item.label;
      const rawLabel = typeof item.label === 'string'
        ? item.label
        : item.label && typeof item.label.label === 'string'
          ? item.label.label
          : '';
      const label = rawLabel.trim() || rawLabel;
      const functionLike = item.kind === 2 || item.kind === 3 || item.kind === 4;
      if (functionLike) {
        insertText = String(item.filterText || label.split('(')[0] || insertText).trim();
      }
      const mapped = {
        label,
        kind: completionKind(monaco, item.kind),
        detail: item.detail || '',
        documentation: markdown(item.documentation),
        insertText,
        filterText: item.filterText,
        sortText: '1:' + (item.sortText || label),
        preselect: !!item.preselect,
        range: monacoRange(monaco, editRange) || fallbackRange
      };
      if (item.insertTextFormat === 2 && !functionLike) {
        mapped.insertTextRules = monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet;
      }
      if (Array.isArray(item.commitCharacters)) mapped.commitCharacters = item.commitCharacters;
      if (Array.isArray(item.additionalTextEdits)) {
        mapped.additionalTextEdits = item.additionalTextEdits.map(mapTextEdit).filter(Boolean);
      }
      if (item.tags && item.tags.includes(1)) mapped.tags = [monaco.languages.CompletionItemTag.Deprecated];
      return mapped;
    }

    async function provideCompletionItems(model, position, context) {
      const params = {
        textDocument: { uri: '' },
        position: lspPosition(position),
        context: {
          triggerKind: triggerKind(monaco, context),
          triggerCharacter: context && context.triggerCharacter ? context.triggerCharacter : undefined
        }
      };
      let result = await requestForModel(model, 'textDocument/completion', params, 2500);
      let items = Array.isArray(result) ? result : result && Array.isArray(result.items) ? result.items : [];
      // clangd 在刚发布首批诊断后偶尔仍会给第一次显式补全返回空集；短暂重试一次。
      if (items.length === 0 && currentStatus.state === 'ready') {
        await new Promise((resolve) => setTimeout(resolve, 120));
        result = await requestForModel(model, 'textDocument/completion', params, 2500);
        items = Array.isArray(result) ? result : result && Array.isArray(result.items) ? result.items : [];
      }
      return {
        suggestions: items.map((item) => mapCompletionItem(model, position, item)),
        incomplete: !!(result && result.isIncomplete)
      };
    }

    disposables.push(monaco.languages.registerCompletionItemProvider('cpp', {
      triggerCharacters: ['.', '>', ':', '<', '"', '/', '\\'],
      provideCompletionItems
    }));

    disposables.push(monaco.languages.registerSignatureHelpProvider('cpp', {
      signatureHelpTriggerCharacters: ['(', ','],
      signatureHelpRetriggerCharacters: [','],
      provideSignatureHelp: async (model, position, _token, context) => {
        const result = await requestForModel(model, 'textDocument/signatureHelp', {
          textDocument: { uri: '' },
          position: lspPosition(position),
          context: {
            triggerKind: context && context.triggerKind ? context.triggerKind : 1,
            triggerCharacter: context && context.triggerCharacter,
            isRetrigger: !!(context && context.isRetrigger)
          }
        }, 2500);
        if (!result || !Array.isArray(result.signatures)) return null;
        return {
          value: {
            signatures: result.signatures.map((signature) => ({
              label: signature.label,
              documentation: markdown(signature.documentation),
              parameters: (signature.parameters || []).map((parameter) => ({
                label: parameter.label,
                documentation: markdown(parameter.documentation)
              })),
              activeParameter: signature.activeParameter
            })),
            activeSignature: result.activeSignature || 0,
            activeParameter: result.activeParameter || 0
          },
          dispose() {}
        };
      }
    }));

    disposables.push(monaco.languages.registerHoverProvider('cpp', {
      provideHover: async (model, position) => {
        const result = await requestForModel(model, 'textDocument/hover', {
          textDocument: { uri: '' },
          position: lspPosition(position)
        }, 3500);
        if (!result) return null;
        return {
          range: monacoRange(monaco, result.range) || undefined,
          contents: hoverContents(result.contents)
        };
      }
    }));

    disposables.push(monaco.languages.registerDefinitionProvider('cpp', {
      provideDefinition: async (model, position) => {
        const result = await requestForModel(model, 'textDocument/definition', {
          textDocument: { uri: '' },
          position: lspPosition(position)
        }, 5000);
        const entries = Array.isArray(result) ? result : result ? [result] : [];
        return entries.map((entry) => locationFromLsp(monaco, entry, resolveLanguageUri)).filter(Boolean);
      }
    }));

    disposables.push(monaco.languages.registerReferenceProvider('cpp', {
      provideReferences: async (model, position, context) => {
        const result = await requestForModel(model, 'textDocument/references', {
          textDocument: { uri: '' },
          position: lspPosition(position),
          context: { includeDeclaration: !!(context && context.includeDeclaration) }
        }, 7000);
        return (Array.isArray(result) ? result : [])
          .map((entry) => locationFromLsp(monaco, entry, resolveLanguageUri))
          .filter(Boolean);
      }
    }));

    async function workspaceEdits(edit) {
      const pending = [];
      if (edit && edit.changes) {
        for (const [uri, edits] of Object.entries(edit.changes)) {
          for (const textEdit of edits || []) pending.push({ uri, textEdit, version: undefined });
        }
      }
      if (edit && Array.isArray(edit.documentChanges)) {
        for (const change of edit.documentChanges) {
          if (!change || !change.textDocument || !Array.isArray(change.edits)) continue;
          for (const textEdit of change.edits) {
            pending.push({
              uri: change.textDocument.uri,
              textEdit,
              version: change.textDocument.version
            });
          }
        }
      }
      const resources = new Map();
      for (const item of pending) {
        const resource = resolveLanguageUri(item.uri);
        if (resource.scheme !== 'file') continue;
        const key = resource.toString();
        if (!resources.has(key) && typeof options.ensureModel === 'function') {
          await options.ensureModel(resource);
        }
        resources.set(key, resource);
      }
      return pending.map((item) => {
        let resource = resolveLanguageUri(item.uri);
        let model = monaco.editor.getModel(resource);
        if (!model) {
          model = monaco.editor.getModels().find((candidate) => (
            sameLanguageUri(candidate.uri, resource)
          ));
          if (model) resource = model.uri;
        }
        return {
          resource,
          textEdit: {
            range: monacoRange(monaco, item.textEdit.range),
            text: item.textEdit.newText
          },
          versionId: model && !model.isDisposed() ? model.getVersionId() : undefined
        };
      }).filter((item) => item.textEdit.range);
    }

    disposables.push(monaco.languages.registerRenameProvider('cpp', {
      resolveRenameLocation: async (model, position) => {
        const result = await requestForModel(model, 'textDocument/prepareRename', {
          textDocument: { uri: '' },
          position: lspPosition(position)
        }, 5000);
        if (!result) return { rejectReason: '当前位置无法重命名。' };
        const range = result.range || result;
        return {
          range: monacoRange(monaco, range),
          text: result.placeholder || model.getValueInRange(monacoRange(monaco, range))
        };
      },
      provideRenameEdits: async (model, position, newName) => {
        const result = await requestForModel(model, 'textDocument/rename', {
          textDocument: { uri: '' },
          position: lspPosition(position),
          newName
        }, 10000);
        if (!result) return { edits: [], rejectReason: 'clangd 未能生成重命名修改。' };
        const edits = await workspaceEdits(result);
        return edits.length ? { edits } : { edits: [], rejectReason: '没有找到可重命名的引用。' };
      }
    }));

    function applyDiagnostics(payload) {
      if (!payload || !payload.uri) return;
      const record = Array.from(records.values()).find((candidate) => (
        sameLanguageUri(candidate.uri, payload.uri)
      ));
      const model = record && record.model;
      if (!model || model.isDisposed()) return;
      const diagnosticVersion = Number(payload.version);
      record.parsedVersion = Number.isFinite(diagnosticVersion)
        ? Math.max(record.parsedVersion, diagnosticVersion)
        : Math.max(record.parsedVersion, record.lastSentVersion);
      const markers = (payload.diagnostics || []).map((diagnostic) => {
        const range = monacoRange(monaco, diagnostic.range);
        return {
          severity: diagnosticSeverity(monaco, diagnostic.severity),
          message: diagnostic.message || '',
          source: diagnostic.source || 'clangd',
          code: diagnostic.code,
          startLineNumber: range ? range.startLineNumber : 1,
          startColumn: range ? range.startColumn : 1,
          endLineNumber: range ? range.endLineNumber : 1,
          endColumn: range ? Math.max(range.endColumn, range.startColumn + 1) : 2,
          relatedInformation: Array.isArray(diagnostic.relatedInformation)
            ? diagnostic.relatedInformation.map((info) => {
              const location = locationFromLsp(monaco, info.location, resolveLanguageUri);
              return location ? {
                resource: location.uri,
                startLineNumber: location.range.startLineNumber,
                startColumn: location.range.startColumn,
                endLineNumber: location.range.endLineNumber,
                endColumn: location.range.endColumn,
                message: info.message || ''
              } : null;
            }).filter(Boolean)
            : undefined
        };
      });
      const shouldApply = typeof options.shouldApplyDiagnostics !== 'function' ||
        options.shouldApplyDiagnostics(model, payload, markers) !== false;
      monaco.editor.setModelMarkers(model, 'clangd', shouldApply ? markers : []);
      if (typeof options.onDiagnostics === 'function') {
        options.onDiagnostics(model, payload.diagnostics || [], markers);
      }
    }

    api.onLanguageStatus(setStatus);
    api.onLanguageDiagnostics(applyDiagnostics);
    disposables.push(monaco.editor.onDidCreateModel((model) => {
      if (cppModel(model)) openModel(model);
    }));
    for (const model of monaco.editor.getModels()) {
      if (cppModel(model)) openModel(model);
    }
    api.getLanguageStatus().then(setStatus);

    const client = {
      isReady: () => currentStatus.state === 'ready',
      isModelReady: (model) => {
        const record = model && recordForModel(model);
        return currentStatus.state === 'ready' && !!(
          record &&
          record.lastSentVersion >= model.getVersionId() &&
          record.parsedVersion >= model.getVersionId()
        );
      },
      status: () => ({ ...currentStatus }),
      restart: () => api.restartLanguageService(),
      flushModel,
      saveModel,
      request: (model, method, params, timeoutMs) => requestForModel(model, method, params, timeoutMs),
      rename: async (model, position, newName) => {
        const result = await requestForModel(model, 'textDocument/rename', {
          textDocument: { uri: '' },
          position: lspPosition(position),
          newName
        }, 10000);
        return result ? workspaceEdits(result) : [];
      },
      complete: async (model, position) => {
        const result = await provideCompletionItems(model, position, {
          triggerKind: monaco.languages.CompletionTriggerKind.Invoke
        });
        return result.suggestions;
      },
      dispose: () => {
        for (const record of Array.from(records.values())) closeRecord(record);
        for (const disposable of disposables) disposable.dispose();
      }
    };
    window.CppClangd = client;
    return client;
  }

  window.initClangdClient = initClangdClient;
})();
