"use strict";

(function startSQLiteStudio(global) {
  const HISTORY_PREFIX = "sqlite-scratch-history-v3:";
  const EDITOR_PREFIX = "sqlite-scratch-editor-v3:";
  const EXPLORER_VISIBILITY_KEY = "sqlite-scratch-explorer-visible-v1";
  const MAX_HISTORY = 50;
  const MAX_RENDERED_ROWS = 1000;
  const DIAGRAM_PAGE_SIZE = 50;
  const DIAGRAM_DRAG_THRESHOLD = 6;
  const diagramPositions = new WeakMap();
  const elements = {};
  const diagram = { tables: [], relationships: [], selected: null, offset: 0, drag: null, suppressClick: false };
  const blockImpact = { steps: [], selected: null, preview: null, error: "", timer: null, revision: 0, database: null, refreshing: false };
  let blockGraph;
  const state = {
    workspace: null,
    builder: null,
    schema: [],
    history: [],
    lastExecution: null,
    busy: false,
    editorSaveTimer: null,
  };

  let resolveReady;
  let rejectReady;
  global.sqlStudioReady = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });

  const STATIC_IDS = [
    "loadingScreen", "runtimeBadge", "saveState", "openHelpButton", "databaseSelect",
    "newDatabaseButton", "renameDatabaseButton", "deleteDatabaseButton", "importDatabaseInput",
    "exportDatabaseButton", "databaseMeta", "schemaPane", "schemaSearchInput", "refreshSchemaButton",
    "schemaTree", "historyPane", "clearHistoryButton", "historyList", "editorMode", "blocksMode",
    "templateSelect", "insertTemplateButton", "explainButton", "clearEditorButton", "sqlEditor",
    "transactionBadge", "editorStats", "editorHint", "executionScope", "runEditorButton",
    "clearResultsButton", "resultsTitle", "resultMeta", "resultOutput", "toastRegion",
    "databaseDialog", "databaseForm", "databaseNameInput", "confirmCreateDatabaseButton", "helpDialog",
    "studioLayout", "databaseExplorer", "explorerToggleButton", "explorerToggleLabel", "collapseExplorerButton",
    "schemaDiagramButton", "schemaDiagram", "diagramDatabaseName", "diagramEmpty", "diagramContent",
    "diagramViewport", "diagramStage", "diagramColumns", "diagramLinks", "diagramPreviewTitle",
    "diagramPageStatus", "diagramPreview", "diagramPagination", "diagramPrevious", "diagramNext", "diagramRelationships",
    "blockImpactStep", "blockImpactBadge", "blockImpactNotice", "blockImpactStatus", "blockImpactContent", "blockImpactDetails", "runBlockButton",
    "blockDiagramViewport", "blockDiagramLegend", "blockDiagramStage", "blockDiagramColumns", "blockDiagramLinks", "blockDiagramRelations",
    "blockDiagramReadout", "blockDiagramDataTitle", "blockDiagramResultButton", "blockDiagramData",
  ];

  function cacheElements() {
    STATIC_IDS.forEach((id) => {
      elements[id] = document.getElementById(id);
    });
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function quoteIdentifier(identifier) {
    const value = String(identifier || "");
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) return value;
    return `"${value.replaceAll('"', '""')}"`;
  }

  function safeGet(key) {
    try {
      return global.localStorage?.getItem(key) || null;
    } catch {
      return null;
    }
  }

  function safeSet(key, value) {
    try {
      global.localStorage?.setItem(key, value);
    } catch {
      // The core database remains persisted in IndexedDB.
    }
  }

  function safeRemove(key) {
    try {
      global.localStorage?.removeItem(key);
    } catch {
      // Ignore unavailable localStorage.
    }
  }

  function formatBytes(bytes) {
    const size = Number(bytes || 0);
    if (size < 1024) return `${size} B`;
    if (size < 1024 ** 2) return `${(size / 1024).toFixed(size < 10240 ? 1 : 0)} KB`;
    return `${(size / 1024 ** 2).toFixed(1)} MB`;
  }

  function formatDuration(milliseconds) {
    const duration = Number(milliseconds || 0);
    return duration < 1 ? "< 1 ms" : `${duration.toFixed(duration < 10 ? 1 : 0)} ms`;
  }

  function formatDate(isoDate) {
    try {
      return new Intl.DateTimeFormat("vi-VN", {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "2-digit",
      }).format(new Date(isoDate));
    } catch {
      return "Vừa xong";
    }
  }

  function showToast(message, type = "success") {
    const toast = document.createElement("div");
    toast.className = `toast toast-${type}`;
    toast.innerHTML = `<span aria-hidden="true">${type === "success" ? "✓" : type === "error" ? "!" : "i"}</span><p>${escapeHtml(message)}</p>`;
    elements.toastRegion.appendChild(toast);
    requestAnimationFrame(() => toast.classList.add("show"));
    global.setTimeout(() => {
      toast.classList.remove("show");
      global.setTimeout(() => toast.remove(), 220);
    }, 3200);
  }

  function setRuntimeStatus(text, mode = "ready") {
    elements.runtimeBadge.className = `runtime-badge ${mode}`;
    elements.runtimeBadge.innerHTML = `<span class="status-dot ${mode}"></span>${escapeHtml(text)}`;
  }

  function setSaveState(text, mode = "saved") {
    elements.saveState.className = `save-state ${mode}`;
    elements.saveState.innerHTML = `<span class="status-dot ${mode}"></span>${escapeHtml(text)}`;
  }

  function setBusy(busy) {
    state.busy = busy;
    elements.runEditorButton.disabled = busy;
    if (state.builder) elements.runBlockButton.disabled = busy || !state.builder.buildSql().valid;
    elements.runEditorButton.classList.toggle("is-running", busy);
    elements.databaseSelect.disabled = busy;
    elements.schemaDiagramButton.disabled = busy;
    if (busy) {
      elements.runEditorButton.innerHTML = '<span class="button-spinner" aria-hidden="true"></span>Đang chạy…';
    } else {
      elements.runEditorButton.innerHTML = '<span aria-hidden="true">▶</span>Chạy SQL<kbd>Ctrl/⌘ ↵</kbd>';
    }
  }

  function openDialog(dialog) {
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }

  function closeDialog(dialog) {
    if (typeof dialog.close === "function") dialog.close();
    else dialog.removeAttribute("open");
  }

  function getObjects(type) {
    return state.schema.filter((object) => object.type === type);
  }

  function getFirstQueryableObject() {
    return state.schema.find((object) => object.type === "table")
      || state.schema.find((object) => object.type === "view")
      || null;
  }

  function sampleLiteral(column) {
    const type = String(column?.type || "").toUpperCase();
    if (/INT|REAL|NUM|DEC|DOUBLE|FLOAT/.test(type)) return "1";
    if (/BLOB/.test(type)) return "X'00'";
    return `'Giá trị mẫu'`;
  }

  function getTemplate(templateName) {
    const object = getFirstQueryableObject();
    const table = object?.name || "products";
    const quotedTable = quoteIdentifier(table);
    const columns = object?.columns || [];
    const usableColumns = columns.filter((column) => !(column.primaryKey && /INT/i.test(column.type))).slice(0, 4);
    const firstColumn = columns[0]?.name || "id";
    const valueColumn = usableColumns[0]?.name || columns[1]?.name || "name";

    const templates = {
      select: `SELECT *\nFROM ${quotedTable}\nLIMIT 100;`,
      "student-system": `-- CREATE DATABASE được lớp tương thích của ứng dụng xử lý\nCREATE DATABASE QuanLyHocSinh;\n\nCREATE TABLE Lop (\n  MaLop CHAR(10) PRIMARY KEY,\n  TenLop VARCHAR(50) NOT NULL\n);\n\nCREATE TABLE HocSinh (\n  MaHS CHAR(10) PRIMARY KEY,\n  HoTen VARCHAR(50) NOT NULL,\n  NgaySinh DATE,\n  GioiTinh BOOLEAN,\n  MaLop CHAR(10),\n  DiemTB REAL CHECK (DiemTB BETWEEN 0 AND 10),\n  FOREIGN KEY (MaLop) REFERENCES Lop(MaLop)\n    ON UPDATE CASCADE ON DELETE SET NULL\n);\n\n-- Dữ liệu lớp phải có trước học sinh vì có khóa ngoài\nINSERT INTO Lop (MaLop, TenLop) VALUES\n  ('11A1', 'Lớp 11A1'),\n  ('11A2', 'Lớp 11A2');\n\nINSERT INTO HocSinh (MaHS, HoTen, NgaySinh, GioiTinh, MaLop, DiemTB) VALUES\n  ('HS002', 'Trần Thị Bình', '2008-08-20', FALSE, '11A1', 8.6),\n  ('HS003', 'Lê Minh Châu', '2008-03-15', TRUE, '11A2', 7.9);\n\nSELECT HocSinh.HoTen, Lop.TenLop, HocSinh.DiemTB\nFROM HocSinh\nINNER JOIN Lop ON HocSinh.MaLop = Lop.MaLop\nORDER BY HocSinh.DiemTB DESC;`,
      "create-table": `CREATE TABLE products (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  name TEXT NOT NULL,\n  price REAL NOT NULL DEFAULT 0 CHECK (price >= 0),\n  stock INTEGER NOT NULL DEFAULT 0,\n  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);`,
      "alter-table": `-- SQLite hỗ trợ ADD COLUMN, RENAME COLUMN, RENAME TO và DROP COLUMN\nALTER TABLE ${quotedTable}\nADD COLUMN GhiChu TEXT;`,
      insert: usableColumns.length
        ? `INSERT INTO ${quotedTable} (${usableColumns.map((column) => quoteIdentifier(column.name)).join(", ")})\nVALUES (${usableColumns.map(sampleLiteral).join(", ")});`
        : `INSERT INTO products (name, price, stock)\nVALUES ('Bàn phím', 450000, 12);`,
      update: `UPDATE ${quotedTable}\nSET ${quoteIdentifier(valueColumn)} = ${sampleLiteral(usableColumns[0])}\nWHERE ${quoteIdentifier(firstColumn)} = 1;`,
      delete: `DELETE FROM ${quotedTable}\nWHERE ${quoteIdentifier(firstColumn)} = 1;`,
      join: getObjects("table").some((item) => item.name === "enrollments")
        ? `SELECT s.name, c.title, e.status\nFROM enrollments AS e\nJOIN students AS s ON s.id = e.student_id\nJOIN courses AS c ON c.id = e.course_id\nORDER BY s.name;`
        : `SELECT a.*, b.*\nFROM table_a AS a\nJOIN table_b AS b ON b.a_id = a.id;`,
      group: object && columns.length
        ? `SELECT ${quoteIdentifier(columns.find((column) => /TEXT/i.test(column.type))?.name || firstColumn)} AS nhom,\n       COUNT(*) AS so_luong\nFROM ${quotedTable}\nGROUP BY ${quoteIdentifier(columns.find((column) => /TEXT/i.test(column.type))?.name || firstColumn)}\nHAVING COUNT(*) >= 1\nORDER BY so_luong DESC;`
        : `SELECT category, COUNT(*) AS so_luong\nFROM products\nGROUP BY category\nHAVING COUNT(*) >= 1;`,
      view: `CREATE VIEW ${quoteIdentifier(`view_${table}`)} AS\nSELECT *\nFROM ${quotedTable};\n\nSELECT * FROM ${quoteIdentifier(`view_${table}`)};`,
      index: `CREATE INDEX ${quoteIdentifier(`idx_${table}_${firstColumn}`)}\nON ${quotedTable} (${quoteIdentifier(firstColumn)});`,
      trigger: `CREATE TABLE IF NOT EXISTS audit_log (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  action TEXT NOT NULL,\n  object_name TEXT NOT NULL,\n  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP\n);\n\nCREATE TRIGGER ${quoteIdentifier(`trg_${table}_after_update`)}\nAFTER UPDATE ON ${quotedTable}\nBEGIN\n  INSERT INTO audit_log (action, object_name)\n  VALUES ('UPDATE', '${String(table).replaceAll("'", "''")}');\nEND;`,
      transaction: `BEGIN TRANSACTION;\n\nUPDATE ${quotedTable}\nSET ${quoteIdentifier(valueColumn)} = ${sampleLiteral(usableColumns[0])}\nWHERE ${quoteIdentifier(firstColumn)} = 1;\n\n-- Đổi COMMIT thành ROLLBACK nếu muốn hủy thay đổi\nCOMMIT;`,
      pragma: `PRAGMA database_list;\nPRAGMA table_list;\nPRAGMA foreign_key_check;\nSELECT sqlite_version() AS sqlite_version;`,
    };
    return templates[templateName] || "";
  }

  function starterSql() {
    const object = getFirstQueryableObject();
    if (object) {
      const columns = object.columns?.slice(0, 4).map((column) => quoteIdentifier(column.name)).join(", ") || "*";
      return `SELECT ${columns}\nFROM ${quoteIdentifier(object.name)}\nLIMIT 100;`;
    }
    return `-- Database đang trống. Hãy tạo table đầu tiên.\nCREATE TABLE products (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  name TEXT NOT NULL,\n  price REAL NOT NULL DEFAULT 0\n);\n\nINSERT INTO products (name, price) VALUES\n  ('Bàn phím', 450000),\n  ('Chuột', 220000);\n\nSELECT * FROM products;`;
  }

  function editorStorageKey(name = state.workspace?.currentName) {
    return `${EDITOR_PREFIX}${name || "default"}`;
  }

  function saveEditorNow(name = state.workspace?.currentName) {
    if (!name || !elements.sqlEditor) return;
    safeSet(editorStorageKey(name), elements.sqlEditor.value);
  }

  function loadEditor() {
    const saved = safeGet(editorStorageKey());
    elements.sqlEditor.value = saved ?? starterSql();
    updateEditorStatus();
  }

  function queueEditorSave() {
    global.clearTimeout(state.editorSaveTimer);
    const name = state.workspace?.currentName;
    state.editorSaveTimer = global.setTimeout(() => saveEditorNow(name), 180);
  }

  function getEditorSelection() {
    const start = elements.sqlEditor.selectionStart;
    const end = elements.sqlEditor.selectionEnd;
    const hasSelection = Number.isInteger(start) && Number.isInteger(end) && end > start;
    return {
      hasSelection,
      sql: hasSelection ? elements.sqlEditor.value.slice(start, end) : elements.sqlEditor.value,
    };
  }

  function updateEditorStatus() {
    const text = elements.sqlEditor.value;
    const lines = text ? text.split("\n").length : 0;
    elements.editorStats.textContent = `${lines} dòng · ${text.length} ký tự`;
    const selection = getEditorSelection();
    elements.executionScope.textContent = selection.hasSelection
      ? `Sẽ chỉ chạy ${selection.sql.length} ký tự đang chọn`
      : "Sẽ chạy toàn bộ nội dung editor";
    elements.editorHint.textContent = selection.hasSelection
      ? "Đang chọn một phần câu lệnh"
      : "Chọn một đoạn để chỉ chạy đoạn đó";
  }

  function setEditorSql(sql, options = {}) {
    elements.sqlEditor.value = String(sql || "");
    saveEditorNow();
    updateEditorStatus();
    if (options.switchToEditor !== false) setMode("editor");
    if (options.focus !== false) elements.sqlEditor.focus();
  }

  function setMode(mode) {
    document.querySelectorAll("[data-mode-tab]").forEach((button) => {
      const active = button.dataset.modeTab === mode;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    elements.editorMode.hidden = mode !== "editor";
    elements.blocksMode.hidden = mode !== "blocks";
  }

  function setSideTab(tab) {
    document.querySelectorAll("[data-side-tab]").forEach((button) => {
      const active = button.dataset.sideTab === tab;
      button.classList.toggle("active", active);
      button.setAttribute("aria-selected", String(active));
    });
    elements.schemaPane.hidden = tab !== "schema";
    elements.historyPane.hidden = tab !== "history";
  }

  function setExplorerOpen(open, options = {}) {
    const isOpen = Boolean(open);
    elements.databaseExplorer.hidden = !isOpen;
    elements.studioLayout.classList.toggle("explorer-open", isOpen);
    elements.databaseExplorer.setAttribute("aria-hidden", String(!isOpen));
    elements.explorerToggleButton.setAttribute("aria-expanded", String(isOpen));
    elements.explorerToggleButton.setAttribute("aria-label", isOpen ? "Ẩn cấu trúc và lịch sử database" : "Hiện cấu trúc và lịch sử database");
    elements.explorerToggleButton.title = isOpen ? "Ẩn cấu trúc và lịch sử database" : "Hiện cấu trúc và lịch sử database";
    elements.explorerToggleButton.classList.toggle("active", isOpen);
    elements.explorerToggleLabel.textContent = "CSDL";
    if (options.persist !== false) safeSet(EXPLORER_VISIBILITY_KEY, isOpen ? "open" : "closed");
    if (options.focus === false) return;
    global.setTimeout(() => {
      if (isOpen) elements.collapseExplorerButton.focus();
      else elements.explorerToggleButton.focus();
    }, 0);
  }

  function restoreExplorerVisibility() {
    setExplorerOpen(safeGet(EXPLORER_VISIBILITY_KEY) === "open", { persist: false, focus: false });
  }

  function historyStorageKey(name = state.workspace?.currentName) {
    return `${HISTORY_PREFIX}${name || "default"}`;
  }

  function loadHistory() {
    const raw = safeGet(historyStorageKey());
    try {
      state.history = raw ? JSON.parse(raw) : [];
      if (!Array.isArray(state.history)) state.history = [];
    } catch {
      state.history = [];
    }
    renderHistory();
  }

  function addHistory(sql, execution, error = null) {
    const entry = {
      id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
      sql,
      createdAt: new Date().toISOString(),
      success: !error,
      statements: execution?.statements || 0,
      affectedRows: execution?.affectedRows || 0,
      resultRows: execution?.results?.reduce((sum, result) => sum + result.values.length, 0) || 0,
      durationMs: execution?.durationMs || 0,
      error: error ? String(error.message || error) : "",
    };
    state.history = [entry, ...state.history].slice(0, MAX_HISTORY);
    safeSet(historyStorageKey(), JSON.stringify(state.history));
    renderHistory();
  }

  function renderHistory() {
    if (!state.history.length) {
      elements.historyList.innerHTML = `
        <div class="explorer-empty">
          <span aria-hidden="true">↺</span>
          <strong>Chưa có lịch sử</strong>
          <p>Các câu SQL đã chạy sẽ xuất hiện ở đây.</p>
        </div>`;
      return;
    }

    elements.historyList.innerHTML = state.history.map((entry) => `
      <button class="history-entry ${entry.success ? "success" : "failed"}" type="button" data-history-id="${escapeHtml(entry.id)}">
        <span class="history-status" aria-hidden="true">${entry.success ? "✓" : "!"}</span>
        <span class="history-content">
          <code>${escapeHtml(entry.sql.replace(/\s+/g, " ").trim().slice(0, 150))}</code>
          <small>${formatDate(entry.createdAt)} · ${formatDuration(entry.durationMs)}${entry.success ? ` · ${entry.resultRows} dòng kết quả` : " · Có lỗi"}</small>
        </span>
      </button>
    `).join("");
  }

  function schemaGroupLabel(type) {
    return { table: "TABLES", view: "VIEWS", index: "INDEXES", trigger: "TRIGGERS" }[type] || type.toUpperCase();
  }

  function schemaIcon(type) {
    return { table: "▦", view: "◫", index: "⌕", trigger: "⚡" }[type] || "•";
  }

  function renderSchema() {
    if (!state.schema.length) {
      elements.schemaTree.innerHTML = `
        <div class="explorer-empty">
          <span aria-hidden="true">▰</span>
          <strong>Database đang trống</strong>
          <p>Kéo khối CREATE TABLE để khai báo bảng đầu tiên.</p>
          <button class="text-button" type="button" data-empty-block="create-table">Thêm khối CREATE TABLE</button>
        </div>`;
      return;
    }

    const types = ["table", "view", "index", "trigger"];
    elements.schemaTree.innerHTML = types.map((type) => {
      const objects = state.schema.filter((object) => object.type === type);
      if (!objects.length) return "";
      return `
        <section class="schema-group" data-schema-group="${type}">
          <div class="schema-group-title"><span>${schemaGroupLabel(type)}</span><b>${objects.length}</b></div>
          ${objects.map((object) => renderSchemaObject(object)).join("")}
        </section>`;
    }).join("");
  }

  function renderSchemaObject(object) {
    const searchable = [object.name, object.tableName, ...object.columns.map((column) => `${column.name} ${column.type}`)].join(" ").toLocaleLowerCase("vi");
    const canQuery = object.type === "table" || object.type === "view";
    return `
      <details class="schema-object" data-schema-search="${escapeHtml(searchable)}">
        <summary>
          <span class="schema-object-icon ${object.type}" aria-hidden="true">${schemaIcon(object.type)}</span>
          <strong title="${escapeHtml(object.name)}">${escapeHtml(object.name)}</strong>
          ${canQuery ? `<small>${object.columns.length} cột</small>` : `<small>${escapeHtml(object.tableName || "")}</small>`}
          <span class="schema-chevron" aria-hidden="true">›</span>
        </summary>
        <div class="schema-object-body">
          ${object.columns.length ? `
            <div class="schema-columns">
              ${object.columns.map((column) => `
                <button type="button" class="schema-column" data-insert-identifier="${escapeHtml(column.name)}" title="Chèn tên cột vào editor">
                  <span>${column.primaryKey ? "◇" : column.notNull ? "◆" : "○"}</span>
                  <strong>${escapeHtml(column.name)}</strong>
                  <small>${escapeHtml(column.type)}${column.primaryKey ? " · PK" : ""}</small>
                </button>
              `).join("")}
            </div>` : ""}
          ${object.foreignKeys.length ? `
            <div class="foreign-key-list">
              <span class="mini-label">FOREIGN KEYS</span>
              ${object.foreignKeys.map((key) => `<code>${escapeHtml(key.from)} → ${escapeHtml(key.table)}.${escapeHtml(key.to)}</code>`).join("")}
            </div>` : ""}
          <div class="schema-object-actions">
            ${canQuery ? `<button class="text-button" type="button" data-preview-object="${escapeHtml(object.name)}">Xem 100 dòng</button>` : ""}
            <button class="text-button" type="button" data-insert-identifier="${escapeHtml(object.name)}">Chèn tên</button>
          </div>
          ${object.sql ? `<details class="object-ddl"><summary>Xem câu lệnh DDL</summary><pre><code>${escapeHtml(object.sql)}</code></pre></details>` : ""}
        </div>
      </details>`;
  }

  function applySchemaSearch() {
    const needle = elements.schemaSearchInput.value.trim().toLocaleLowerCase("vi");
    elements.schemaTree.querySelectorAll("[data-schema-search]").forEach((object) => {
      object.hidden = Boolean(needle) && !object.dataset.schemaSearch.includes(needle);
    });
    elements.schemaTree.querySelectorAll("[data-schema-group]").forEach((group) => {
      const visible = [...group.querySelectorAll("[data-schema-search]")].some((object) => !object.hidden);
      group.hidden = !visible;
    });
  }

  function insertAtCursor(text) {
    const editor = elements.sqlEditor;
    const start = editor.selectionStart ?? editor.value.length;
    const end = editor.selectionEnd ?? start;
    editor.setRangeText(text, start, end, "end");
    saveEditorNow();
    updateEditorStatus();
    setMode("editor");
    editor.focus();
  }

  async function refreshDatabaseList() {
    const databases = await state.workspace.listDatabases();
    elements.databaseSelect.innerHTML = databases.map((database) => `
      <option value="${escapeHtml(database.name)}" ${database.name === state.workspace.currentName ? "selected" : ""}>
        ${escapeHtml(database.name)}
      </option>`).join("");
  }

  async function refreshSchema(options = {}) {
    state.schema = state.workspace.getSchema();
    renderSchema();
    applySchemaSearch();
    if (state.builder) {
      blockImpact.refreshing = options.impactRevision === blockImpact.revision;
      try {
        if (options.newDatabase) state.builder.setDatabase(state.workspace.currentName, state.schema, { preserveBlocks: options.preserveBlocks });
        else state.builder.updateSchema(state.schema);
      } finally {
        blockImpact.refreshing = false;
      }
    }
    const status = state.workspace.getStatus();
    const tables = getObjects("table").length;
    const views = getObjects("view").length;
    elements.databaseMeta.innerHTML = `<span>${tables} bảng${views ? ` · ${views} view` : ""} · ${formatBytes(status.size)}</span>`;
    elements.transactionBadge.hidden = !status.transactionOpen;
    return state.schema;
  }

  async function refreshWorkspace(options = {}) {
    await refreshDatabaseList();
    await refreshSchema({ newDatabase: true });
    loadHistory();
    if (options.loadEditor !== false) loadEditor();
    const status = state.workspace.getStatus();
    setRuntimeStatus(`v${status.sqliteVersion}`, "ready");
    setSaveState(status.storageMode === "indexeddb" ? "Đã lưu" : "Lưu tạm", status.storageMode === "indexeddb" ? "saved" : "warning");
  }

  function renderValue(value) {
    if (value === null || value === undefined) return '<span class="null-value">NULL</span>';
    if (value instanceof Uint8Array) return `<span class="blob-value">BLOB · ${value.byteLength} bytes</span>`;
    if (typeof value === "object") return escapeHtml(JSON.stringify(value));
    return escapeHtml(value);
  }

  function renderResultTable(columns, rows) {
    return `
      <div class="table-scroll" tabindex="0">
        <table class="result-table">
          <thead><tr>${columns.map((column) => `<th scope="col">${escapeHtml(column)}</th>`).join("")}</tr></thead>
          <tbody>${rows.map((row) => `<tr>${row.map((value) => `<td>${renderValue(value)}</td>`).join("")}</tr>`).join("")}</tbody>
        </table>
      </div>`;
  }

  function renderImpactSchema(table, heading, other, change) {
    if (!table) return "";
    const fields = new Set(other?.columns.map((column) => column.name));
    return `
      <section class="impact-card">
        <h3>${escapeHtml(heading)} <code>${escapeHtml(table.name)}</code></h3>
        <ul class="impact-fields">
          ${table.columns.map((column) => `
            <li${change && !fields.has(column.name) ? ` class="impact-${change}"` : ""}>
              <code>${escapeHtml(column.name)}</code>
              <span class="impact-field-type">${escapeHtml(column.type)}</span>
              ${column.primaryKey ? '<abbr class="diagram-key diagram-key-primary" title="Khóa chính">PK</abbr>' : ""}
              ${column.foreignKeys.length ? '<abbr class="diagram-key diagram-key-foreign" title="Khóa ngoại">FK</abbr>' : ""}
              ${column.foreignKeys.map((key) => `<small>→ <code>${escapeHtml(key.table)}${key.to ? `.${escapeHtml(key.to)}` : ""}</code></small>`).join("")}
            </li>`).join("")}
        </ul>
      </section>`;
  }

  function renderImpactRows(heading, data, tone = "") {
    if (!data) return "";
    const columns = data.columns.map((column) => typeof column === "string" ? column : column.name);
    let count = `${data.values.length} dòng`;
    if (data.hasMore) count = data.totalRows ? `${data.values.length}/${data.totalRows} dòng` : `${data.values.length} dòng đầu`;
    return `
      <section class="impact-card${tone ? ` impact-${tone}` : ""}">
        <h3>${escapeHtml(heading)} <small>${count}</small></h3>
        ${renderResultTable(columns, data.values)}
      </section>`;
  }

  function renderBlockImpact() {
    const index = blockImpact.steps.findIndex((step) => step.id === blockImpact.selected);
    const step = blockImpact.steps[index];
    const detail = blockImpact.preview?.steps[index];
    if (detail) renderBlockDiagram(index, detail);
    else hideBlockDiagram();
    elements.blockImpactContent.innerHTML = "";
    elements.blockImpactDetails.hidden = true;
    const status = elements.blockImpactStatus;
    status.classList.toggle("is-error", Boolean(blockImpact.error) || detail?.status === "error");
    if (!step || !detail) {
      status.textContent = blockImpact.error || (step ? "Đang cập nhật…" : "Thêm khối để xem bảng và quan hệ.");
      return;
    }
    if (detail.status !== "ok") {
      status.textContent = detail.error || "Hoàn thiện khối phía trước để xem bước này.";
      return;
    }

    const { before, after, result, changes, databaseTables } = detail;
    let message = "";
    let content = "";
    switch (step.type) {
      case "create-database":
        message = `Cơ sở dữ liệu ${step.databaseName} có ${databaseTables.length} bảng.`;
        if (databaseTables.length) {
          content = `<ul class="impact-database-tables">${databaseTables.map((name) => `<li><code>${escapeHtml(name)}</code></li>`).join("")}</ul>`;
        }
        break;
      case "create-table":
        message = `Bảng ${after?.name || step.tableAfter} có ${after?.columns.length || 0} cột.`;
        content = renderImpactSchema(after, "", before, "added") + renderImpactRows("Dữ liệu trong bảng", after);
        break;
      case "alter-table":
        content = renderImpactSchema(before, "Trước", after, "removed") + renderImpactSchema(after, "Sau", before, "added")
          + renderImpactRows("Dữ liệu sau thay đổi", after);
        break;
      case "insert":
      case "update":
      case "delete":
        message = changes ? `SQLite ghi nhận ${changes} dòng thay đổi.` : "Không có dòng nào thay đổi.";
        if (step.type === "insert") content = renderImpactRows("Dòng được thêm", result, "added");
        if (step.type === "update") {
          content = renderImpactRows("Trước khi sửa", before, "removed") + renderImpactRows("Sau khi sửa", result, "added");
        }
        if (step.type === "delete") content = renderImpactRows("Dòng được xóa", result || before, "removed");
        content += renderImpactRows("Dữ liệu trong bảng sau lệnh", after);
        break;
      default: {
        const prior = blockImpact.preview.steps[index - 1]?.result;
        const canCompare = !["select", "from"].includes(step.type) && prior;
        if (canCompare) content = renderImpactRows("Trước khối này", prior);
        content += renderImpactRows(canCompare ? "Sau khối này" : "Kết quả", result, "added");
        break;
      }
    }
    status.textContent = message;
    elements.blockImpactContent.innerHTML = content;
    elements.blockImpactDetails.hidden = !content;
  }

  async function loadBlockImpact(steps, revision) {
    try {
      const preview = await state.workspace.previewBlockSteps(steps);
      if (revision !== blockImpact.revision) return;
      blockImpact.preview = preview;
      elements.blockImpactNotice.textContent = preview.snapshotWarning || "";
      elements.blockImpactNotice.hidden = !preview.snapshotWarning;
    } catch (error) {
      if (revision !== blockImpact.revision) return;
      blockImpact.error = `Không thể xem trước: ${error.message || error}`;
    }
    renderBlockImpact();
  }

  function queueBlockImpact(steps, editedId) {
    if (state.busy) elements.runBlockButton.disabled = true;
    if (blockImpact.refreshing) return;
    global.clearTimeout(blockImpact.timer);
    const revision = ++blockImpact.revision;
    const database = state.workspace.currentName;
    const previous = database === blockImpact.database ? blockImpact.steps : [];
    const previousById = new Map(previous.map((step) => [step.id, step]));
    const latest = steps.findLast((step) => !previousById.has(step.id))
      || steps.find((step) => JSON.stringify(step) !== JSON.stringify(previousById.get(step.id)))
      || steps.find((step, index) => step.id !== previous[index]?.id);
    const selected = editedId ?? latest?.id ?? blockImpact.selected;
    blockImpact.selected = steps.some((step) => step.id === selected) ? selected : steps.at(-1)?.id;
    blockImpact.database = database;
    blockImpact.steps = steps;
    blockImpact.preview = null;
    blockImpact.error = "";
    elements.blockImpactBadge.textContent = "Mô phỏng";
    elements.blockImpactBadge.title = "Chỉ áp dụng vào cơ sở dữ liệu khi bấm Chạy SQL";
    const picker = elements.blockImpactStep;
    picker.hidden = !steps.length;
    picker.innerHTML = steps.map((step, index) => `<option value="${escapeHtml(step.id)}">${index + 1}. ${escapeHtml(step.label)}</option>`).join("");
    picker.value = blockImpact.selected ?? "";
    elements.blockImpactNotice.hidden = true;
    renderBlockImpact();
    if (!steps.length) return;

    blockImpact.timer = global.setTimeout(() => loadBlockImpact(steps, revision), 120);
  }

  function foldSqliteName(name) {
    return name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
  }

  function getDiagramRelationships(tables) {
    const byName = new Map(tables.map((table) => [foldSqliteName(table.name), table]));
    return tables.flatMap((table) => {
      const groups = new Map();
      table.foreignKeys.forEach((key) => {
        if (!groups.has(key.id)) groups.set(key.id, []);
        groups.get(key.id).push(key);
      });
      return Array.from(groups.values(), (keys) => {
        keys.sort((left, right) => left.sequence - right.sequence);
        const referencedName = keys[0].table;
        const target = byName.get(foldSqliteName(referencedName));
        const targetKey = new Map(target?.columns.filter((column) => column.primaryKey)
          .map((column) => [column.primaryKeyPosition, column.name]));
        return {
          source: table.name,
          sourceColumns: keys.map((key) => key.from),
          target: target?.name ?? null,
          referencedName,
          targetColumns: keys.map((key) => key.to ?? targetKey.get(key.sequence + 1)),
        };
      });
    });
  }

  function getDiagramColumns(tables, relationships) {
    const children = new Set(tables.map((table) => table.name));
    const outgoing = new Map(tables.map((table) => [table.name, []]));
    const rank = new Map();
    relationships.forEach(({ source, target }) => {
      if (target === null || target === source) return;
      children.delete(target);
      outgoing.get(source).push(target);
    });
    for (const name of [...children, ...outgoing.keys()]) {
      if (rank.has(name)) continue;
      rank.set(name, 0);
      const queue = [name];
      for (const source of queue) {
        for (const target of outgoing.get(source)) {
          if (rank.has(target)) continue;
          rank.set(target, rank.get(source) + 1);
          queue.push(target);
        }
      }
    }
    const columns = [[], [], []];
    const standalone = children.size === tables.length;
    tables.forEach((table, index) => {
      const column = standalone ? index % columns.length : Math.min(rank.get(table.name), columns.length - 1);
      columns[column].push({ table, index });
    });
    return columns.filter((column) => column.length);
  }

  function renderDiagramCard(table, index) {
    const foreign = new Set(table.foreignKeys.map((key) => key.from));
    const keyColumns = table.columns.filter((column) => column.primaryKey || foreign.has(column.name));
    const otherColumns = table.columns.filter((column) => !column.primaryKey && !foreign.has(column.name));
    const visible = [...keyColumns, ...otherColumns].slice(0, 5);
    const remaining = table.columns.length - visible.length;
    return `
      <button class="diagram-card" type="button" draggable="false" data-diagram-table="${index}" aria-pressed="false" aria-label="Xem bảng ${escapeHtml(table.name)}">
        <span class="diagram-card-title">${escapeHtml(table.name)}</span>
        <span class="diagram-fields">
          ${visible.map((column) => renderDiagramField(column, foreign.has(column.name))).join("")}
          ${remaining ? `<span class="diagram-field-count">+${remaining} cột</span>` : ""}
        </span>
      </button>`;
  }

  function renderDiagramField(column, foreign, output = false, joined = false, showSchemaKeys = true) {
    return `
      <span class="diagram-field${output ? " is-output" : ""}${joined ? " is-join-key" : ""}" title="${escapeHtml(column.name)}" data-diagram-field="${escapeHtml(column.name)}">
        <span class="diagram-field-name">${escapeHtml(column.name)}</span>
        ${showSchemaKeys && column.primaryKey ? '<abbr class="diagram-key diagram-key-primary" title="Khóa chính">PK</abbr>' : ""}
        ${showSchemaKeys && foreign ? '<abbr class="diagram-key diagram-key-foreign" title="Khóa ngoại">FK</abbr>' : ""}
        ${output ? '<span class="block-graph-key block-graph-output">Lấy</span>' : ""}
        ${joined ? '<span class="block-graph-key block-graph-join">Nối</span>' : ""}
      </span>`;
  }

  function renderDiagramPaths(stageElement, columns, tables, relationships, markers, selected) {
    if (!relationships.length) return "";
    const stage = stageElement.getBoundingClientRect();
    const cards = new Map(Array.from(columns.querySelectorAll("[data-diagram-table]"), (card) => {
      const { name } = tables[Number(card.dataset.diagramTable)];
      const rect = card.getBoundingClientRect();
      return [name, {
        card,
        left: rect.left - stage.left,
        right: rect.right - stage.left,
        top: rect.top - stage.top,
        bottom: rect.bottom - stage.top,
      }];
    }));
    const pairs = new Set();
    const paths = [];
    for (const { source, target, join, sourceColumns, targetColumns } of relationships) {
      const from = cards.get(source);
      const to = cards.get(target);
      const pair = JSON.stringify([source, target]);
      if (!from || !to || pairs.has(pair)) continue;
      pairs.add(pair);
      const getY = (position, column) => {
        if (!join) return position.top + 24;
        const field = Array.from(position.card.querySelectorAll("[data-diagram-field]"))
          .find((row) => row.dataset.diagramField === column);
        const rect = field?.getBoundingClientRect();
        return rect ? rect.top - stage.top + rect.height / 2 : position.top + 24;
      };
      const y1 = getY(from, sourceColumns[0]);
      const y2 = getY(to, targetColumns[0]);
      let path;
      if (source === target) {
        const x = from.right;
        const bend = x + 31;
        const end = Math.min(from.bottom - 5, from.top + 52);
        path = `M ${x} ${y1} C ${bend} ${y1} ${bend} ${end} ${x} ${end}`;
      } else if (from.right > to.left && to.right > from.left && (from.bottom <= to.top || to.bottom <= from.top)) {
        const down = from.top < to.top;
        const start = down ? from.bottom : from.top;
        const end = down ? to.top : to.bottom;
        const x1 = (from.left + from.right) / 2;
        const x2 = (to.left + to.right) / 2;
        const middle = (start + end) / 2;
        path = `M ${x1} ${start} C ${x1} ${middle} ${x2} ${middle} ${x2} ${end}`;
      } else {
        const forwards = from.left < to.left;
        const x1 = forwards ? from.right : from.left;
        const x2 = forwards ? to.left : to.right;
        const middle = (x1 + x2) / 2;
        path = `M ${x1} ${y1} C ${middle} ${y1} ${middle} ${y2} ${x2} ${y2}`;
      }
      const active = source === selected || target === selected;
      const marker = join ? "" : ` marker-end="url(#${active ? markers.active : markers.normal})"`;
      paths.push(`<path class="diagram-link${active ? " active" : ""}${join ? " is-query-join" : ""}" d="${path}"${marker} />`);
    }
    return paths.join("");
  }

  function drawDiagramLinks() {
    if (!elements.schemaDiagram.open) return;
    elements.diagramLinks.innerHTML = renderDiagramPaths(elements.diagramStage, elements.diagramColumns,
      diagram.tables, diagram.relationships, { normal: "diagramArrow", active: "diagramArrowActive" }, diagram.selected);
  }

  function drawBlockDiagramLinks() {
    if (!blockGraph) return;
    elements.blockDiagramLinks.innerHTML = renderDiagramPaths(elements.blockDiagramStage, elements.blockDiagramColumns,
      blockGraph.tables, blockGraph.relationships, { normal: "blockGraphArrow", active: "blockGraphArrow" }, blockGraph.selected);
  }

  function hideBlockDiagram() {
    blockGraph = null;
    elements.blockDiagramViewport.hidden = true;
    elements.blockDiagramLegend.hidden = true;
    elements.blockDiagramReadout.hidden = true;
    elements.blockDiagramColumns.replaceChildren();
    elements.blockDiagramLinks.replaceChildren();
  }

  function getBlockDiagramTables(index, detail) {
    const names = new Set();
    for (let i = 0; i <= index; i += 1) {
      const step = blockImpact.steps[i];
      const result = blockImpact.preview.steps[i];
      if (result?.status !== "ok") continue;
      if (step.type === "create-database") {
        names.clear();
        result.databaseTables.forEach((name) => names.add(foldSqliteName(name)));
      }
      if (step.tableBefore && step.tableAfter && step.tableBefore !== step.tableAfter) names.delete(foldSqliteName(step.tableBefore));
      if (step.tableAfter) names.add(foldSqliteName(result.after?.name || step.tableAfter));
    }
    if (blockImpact.steps[index].tableBefore && detail.status !== "ok") {
      names.add(foldSqliteName(blockImpact.steps[index].tableBefore));
    }
    return names;
  }

  function renderBlockDiagramCard(table, index, query, relationships, createdTable) {
    const foreign = new Set(table.foreignKeys.map((key) => key.from));
    const selected = new Set(query?.selectedColumns.filter(({ table: name }) => name === table.name).map(({ column }) => column));
    const joined = new Set(relationships.filter((link) => link.join).flatMap((link) => [
      ...(link.source === table.name ? link.sourceColumns : []),
      ...(link.target === table.name ? link.targetColumns : []),
    ]));
    const keyColumns = table.columns.filter((column) => selected.has(column.name) || joined.has(column.name));
    const otherColumns = table.columns.filter((column) => !selected.has(column.name) && !joined.has(column.name));
    otherColumns.sort((left, right) => Number(right.primaryKey || foreign.has(right.name)) - Number(left.primaryKey || foreign.has(left.name)));
    const visible = [...keyColumns, ...otherColumns.slice(0, Math.max(0, 5 - keyColumns.length))];
    const remaining = table.columns.length - visible.length;
    const showNew = createdTable === table.name;
    return `
      <button class="diagram-card block-diagram-card${showNew ? " is-new" : ""}" type="button" data-diagram-table="${index}" aria-pressed="false" aria-label="Xem dữ liệu bảng ${escapeHtml(table.name)}" aria-controls="blockDiagramData">
        <span class="diagram-card-title" title="${escapeHtml(table.name)}">${escapeHtml(table.name)}${showNew ? '<small>Mới</small>' : ""}</span>
        <span class="diagram-fields">
          ${visible.map((column) => renderDiagramField(column, foreign.has(column.name), query?.allColumns || selected.has(column.name), joined.has(column.name), !query)).join("")}
          ${remaining ? `<small class="diagram-field-count">+${remaining} cột</small>` : ""}
        </span>
      </button>`;
  }

  function chooseBlockDiagramData(name) {
    if (!blockGraph) return;
    blockGraph.selected = name;
    const { tables, relationships, result, tablePreviews } = blockGraph;
    elements.blockDiagramColumns.querySelectorAll("[data-diagram-table]").forEach((card) => {
      card.setAttribute("aria-pressed", String(tables[Number(card.dataset.diagramTable)].name === name));
    });
    elements.blockDiagramDataTitle.textContent = name ? `Dữ liệu · ${name}` : "Kết quả truy vấn";
    const resultButton = elements.blockDiagramResultButton;
    resultButton.hidden = !result;
    resultButton.setAttribute("aria-pressed", String(!name));
    const data = name ? tablePreviews?.get(name) : result;
    let note;
    if (!data) note = "Chưa đọc được dữ liệu xem trước.";
    else if (!data.values.length) note = name ? "Bảng chưa có dữ liệu." : "Không có dòng nào khớp truy vấn.";
    else if (data.hasMore) note = `Hiện ${data.values.length} dòng đầu.`;
    else note = `${data.values.length} dòng`;
    elements.blockDiagramData.innerHTML = (data?.values.length ? renderResultTable(data.columns, data.values) : "")
      + `<p class="block-diagram-data-note">${escapeHtml(note)}</p>`;
    const related = name ? relationships.filter((link) => link.source === name || link.target === name) : relationships;
    elements.blockDiagramRelations.hidden = !related.length;
    elements.blockDiagramRelations.innerHTML = related.map((link) => {
      const from = `${link.source} · ${link.sourceColumns.join(", ")}`;
      const target = link.target ?? link.referencedName;
      const to = `${target} · ${link.targetColumns.every((column) => column != null) ? link.targetColumns.join(", ") : "khóa chính"}`;
      return `<li><code>${escapeHtml(from)}</code><span>${link.join ? "=" : "→"}</span><code>${escapeHtml(to)}</code></li>`;
    }).join("");
    drawBlockDiagramLinks();
  }

  function renderBlockDiagram(index, detail) {
    const step = blockImpact.steps[index];
    let query = step.query;
    for (let i = index - 1; !query && step.queryStep && blockImpact.steps[i]?.queryStep; i -= 1) {
      query = blockImpact.steps[i].query;
    }
    const schema = detail.schema || [];
    const names = query ? new Set(query.tables.map(foldSqliteName)) : getBlockDiagramTables(index, detail);
    const involved = new Set(names);
    const links = query ? query.joins.map((link) => ({ ...link, join: true })) : getDiagramRelationships(schema);
    if (!query) {
      links.forEach(({ source, target }) => {
        if (target !== null && (names.has(foldSqliteName(source)) || names.has(foldSqliteName(target)))) {
          involved.add(foldSqliteName(source));
          involved.add(foldSqliteName(target));
        }
      });
    }
    const tables = schema.filter((table) => involved.has(foldSqliteName(table.name)));
    if (!tables.length) return hideBlockDiagram();
    const tableNames = new Map(tables.map((table) => [foldSqliteName(table.name), table.name]));
    const relationships = links.filter((link) => tableNames.has(foldSqliteName(link.source))
      && (link.target === null || tableNames.has(foldSqliteName(link.target))))
      .map((link) => ({ ...link, source: tableNames.get(foldSqliteName(link.source)), target: link.target === null ? null : tableNames.get(foldSqliteName(link.target)) }));
    const result = query && detail.status === "ok" ? detail.result : null;
    blockGraph = { tables, relationships, result, tablePreviews: detail.tablePreviews, selected: null };
    const createdTable = detail.status === "ok" && step.type === "create-table" && !detail.before ? detail.after?.name : null;
    elements.blockDiagramLegend.innerHTML = query ? [
      `<span class="block-graph-key block-graph-output">${query.allColumns ? "Lấy tất cả cột (*)" : "Cột lấy ra"}</span>`,
      relationships.length ? '<span class="block-graph-key block-graph-join">Cột dùng để nối</span>' : "",
    ].join("") : relationships.length ? '<span class="block-graph-key block-graph-join">Quan hệ khóa ngoại</span>' : "";
    elements.blockDiagramColumns.innerHTML = getDiagramColumns(tables, relationships).map((column) =>
      `<div class="diagram-column">${column.map(({ table, index: tableIndex }) =>
        renderBlockDiagramCard(table, tableIndex, query, relationships, createdTable)).join("")}</div>`).join("");
    elements.blockDiagramViewport.hidden = false;
    elements.blockDiagramLegend.hidden = !elements.blockDiagramLegend.innerHTML;
    elements.blockDiagramReadout.hidden = false;
    const affected = detail.after?.name ?? detail.before?.name ?? query?.tables[0];
    const focusedTable = tables.find((table) => affected && foldSqliteName(table.name) === foldSqliteName(affected));
    chooseBlockDiagramData(result ? null : (focusedTable ?? tables[0]).name);
  }

  function moveDiagramCard(card, x, y, stage) {
    const previous = diagramPositions.get(card) || { x: 0, y: 0 };
    const rect = card.getBoundingClientRect();
    const left = rect.left - stage.left - previous.x;
    const top = rect.top - stage.top - previous.y;
    const next = {
      x: Math.max(6 - left, Math.min(x, stage.width - left - rect.width - 32)),
      y: Math.max(6 - top, Math.min(y, stage.height - top - rect.height - 6)),
    };
    diagramPositions.set(card, next);
    card.style.translate = `${next.x}px ${next.y}px`;
  }

  function bindDiagramDrag() {
    const columns = elements.diagramColumns;
    let frame = null;
    columns.addEventListener("pointerdown", (event) => {
      if (!event.isPrimary || event.button !== 0) return;
      diagram.suppressClick = false;
      const card = event.target.closest("[data-diagram-table]");
      if (!card || !event.target.closest(".diagram-card-title")) return;
      const stage = elements.diagramStage.getBoundingClientRect();
      diagram.drag = {
        card,
        pointerId: event.pointerId,
        startX: event.clientX - stage.left,
        startY: event.clientY - stage.top,
        origin: diagramPositions.get(card) || { x: 0, y: 0 },
        active: false,
      };
      card.setPointerCapture(event.pointerId);
    });
    columns.addEventListener("pointermove", (event) => {
      const drag = diagram.drag;
      if (drag?.pointerId !== event.pointerId) return;
      const stage = elements.diagramStage.getBoundingClientRect();
      const dx = event.clientX - stage.left - drag.startX;
      const dy = event.clientY - stage.top - drag.startY;
      if (!drag.active && Math.hypot(dx, dy) < DIAGRAM_DRAG_THRESHOLD) return;
      drag.active = true;
      drag.card.classList.add("is-dragging");
      moveDiagramCard(drag.card, drag.origin.x + dx, drag.origin.y + dy, stage);
      if (frame === null) {
        frame = global.requestAnimationFrame(() => {
          frame = null;
          drawDiagramLinks();
        });
      }
    });
    const finishDrag = (event) => {
      const drag = diagram.drag;
      if (!drag || (event.type !== "close" && drag.pointerId !== event.pointerId)) return;
      drag.card.classList.remove("is-dragging");
      diagram.suppressClick = drag.active && event.type === "pointerup";
      diagram.drag = null;
    };
    columns.addEventListener("pointerup", finishDrag);
    columns.addEventListener("pointercancel", finishDrag);
    columns.addEventListener("lostpointercapture", finishDrag);
    elements.schemaDiagram.addEventListener("close", finishDrag);
  }

  function renderDiagramPage() {
    elements.diagramPreviewTitle.textContent = `Dữ liệu · ${diagram.selected}`;
    let result;
    try {
      result = state.workspace.readTablePage(diagram.selected, diagram.offset, DIAGRAM_PAGE_SIZE + 1);
    } catch (error) {
      elements.diagramPageStatus.textContent = "Không đọc được dữ liệu";
      elements.diagramPreview.innerHTML = `<p class="diagram-message">${escapeHtml(error.message || error)}</p>`;
      elements.diagramPagination.hidden = true;
      return;
    }
    const rows = result.values.slice(0, DIAGRAM_PAGE_SIZE);
    const hasNext = result.values.length > rows.length;
    elements.diagramPageStatus.textContent = rows.length ? `Dòng ${diagram.offset + 1}–${diagram.offset + rows.length}` : "Bảng trống";
    elements.diagramPreview.innerHTML = renderResultTable(result.columns, rows);
    elements.diagramPrevious.disabled = diagram.offset === 0;
    elements.diagramNext.disabled = !hasNext;
    elements.diagramPagination.hidden = elements.diagramPrevious.disabled && elements.diagramNext.disabled;
  }

  function selectDiagramTable(name) {
    diagram.selected = name;
    diagram.offset = 0;
    elements.diagramColumns.querySelectorAll("[data-diagram-table]").forEach((card) => {
      const table = diagram.tables[Number(card.dataset.diagramTable)];
      card.setAttribute("aria-pressed", String(table.name === name));
    });
    const related = diagram.relationships.filter(({ source, target }) => source === name || target === name);
    elements.diagramRelationships.innerHTML = related.length ? `<ul class="diagram-relation-list">${related.map((link) => `
      <li>
        <code>${escapeHtml(`${link.source} (${link.sourceColumns.join(", ")})`)}</code>
        <span class="diagram-relation-arrow" aria-label="tham chiếu">→</span>
        <code>${escapeHtml(`${link.target ?? link.referencedName} (${link.targetColumns.every((column) => column != null) ? link.targetColumns.join(", ") : "khóa chính"})`)}</code>
        ${link.target === null ? '<small>Bảng tham chiếu chưa tồn tại</small>' : ""}
      </li>`).join("")}</ul>` : '<p class="diagram-message">Bảng này chưa có quan hệ khóa ngoại.</p>';
    renderDiagramPage();
    drawDiagramLinks();
  }

  function openSchemaDiagram() {
    diagram.tables = state.workspace.getSchema().filter((object) => object.type === "table");
    diagram.relationships = getDiagramRelationships(diagram.tables);
    diagram.selected = null;
    diagram.suppressClick = false;
    elements.diagramLinks.replaceChildren();
    elements.diagramColumns.innerHTML = getDiagramColumns(diagram.tables, diagram.relationships).map((column) =>
      `<div class="diagram-column">${column.map(({ table, index }) => renderDiagramCard(table, index)).join("")}</div>`).join("");
    elements.diagramDatabaseName.textContent = state.workspace.currentName;
    elements.diagramEmpty.hidden = Boolean(diagram.tables.length);
    elements.diagramContent.hidden = !diagram.tables.length;
    openDialog(elements.schemaDiagram);
    elements.diagramViewport.scrollTop = 0;
    elements.diagramViewport.scrollLeft = 0;
    if (diagram.tables.length) selectDiagramTable(diagram.relationships[0]?.source ?? diagram.tables[0].name);
  }

  function renderExecution(execution) {
    state.lastExecution = execution;
    elements.clearResultsButton.hidden = false;
    elements.resultOutput.hidden = false;
    const totalRows = execution.results.reduce((sum, result) => sum + result.values.length, 0);
    elements.resultMeta.textContent = `${execution.statements} lệnh · ${totalRows} dòng · ${execution.affectedRows} thay đổi · ${formatDuration(execution.durationMs)}`;

    const resultSets = execution.results.map((result, index) => {
      const displayedRows = result.values.slice(0, MAX_RENDERED_ROWS);
      return `
        <article class="result-card">
          <header class="result-card-header">
            <div>
              <span class="result-success-icon" aria-hidden="true">✓</span>
              <strong>Tập kết quả ${index + 1}</strong>
              <small>${result.values.length} dòng × ${result.columns.length} cột</small>
            </div>
            <button class="button button-ghost button-small" type="button" data-download-csv="${index}">Tải CSV</button>
          </header>
          ${renderResultTable(result.columns, displayedRows)}
          ${result.values.length > displayedRows.length ? `<div class="result-truncated">Đang hiển thị ${displayedRows.length}/${result.values.length} dòng. Tải CSV để xem đầy đủ.</div>` : ""}
          <details class="executed-sql"><summary>SQL đã thực thi</summary><pre><code>${escapeHtml(result.sql)}</code></pre></details>
        </article>`;
    }).join("");

    const commandSummary = `
      <article class="execution-summary success">
        <span aria-hidden="true">✓</span>
        <div>
          <strong>SQLite đã thực thi thành công</strong>
          <p>${execution.statements} câu lệnh; ${execution.affectedRows} dòng dữ liệu thay đổi trong ${formatDuration(execution.durationMs)}.${execution.transactionOpen ? " Transaction vẫn đang mở và chưa được lưu." : " Database đã được tự lưu."}</p>
        </div>
      </article>`;
    elements.resultOutput.innerHTML = commandSummary + (resultSets || `
      <article class="no-row-result">
        <span aria-hidden="true">✓</span>
        <strong>Lệnh không trả về bảng kết quả</strong>
        <p>DDL, DML hoặc câu lệnh điều khiển đã chạy xong.</p>
      </article>`);
  }

  function getSqlErrorHint(errorMessage) {
    const message = String(errorMessage || "");
    const missingColumn = message.match(/no such column:\s*([^\s]+)/i)?.[1];
    if (missingColumn) {
      return `Cột ${missingColumn} chưa được khai báo. Nếu cần sắp xếp theo điểm, hãy thêm DiemTB vào CREATE TABLE hoặc dùng ALTER TABLE HocSinh ADD COLUMN DiemTB REAL.`;
    }
    const missingTable = message.match(/no such table:\s*(?:main\.)?([^\s]+)/i)?.[1];
    if (missingTable) {
      return `Bảng ${missingTable} chưa tồn tại. Với khóa ngoài, hãy tạo bảng Lop và thêm các mã lớp trước khi thêm HocSinh.`;
    }
    if (/FOREIGN KEY constraint failed/i.test(message)) {
      return "Giá trị khóa ngoài chưa tồn tại trong bảng cha. Hãy thêm MaLop tương ứng vào bảng Lop trước.";
    }
    if (/has \d+ columns but \d+ values were supplied/i.test(message)) {
      return "Số giá trị không khớp số cột. Nên ghi rõ danh sách cột trong INSERT, nhất là khi bảng có thêm cột DiemTB.";
    }
    if (/already exists/i.test(message)) {
      return "Đối tượng đã tồn tại. Có thể đổi tên, xóa đối tượng cũ hoặc dùng IF NOT EXISTS khi phù hợp.";
    }
    return "";
  }

  function renderExecutionError(error, sql) {
    state.lastExecution = null;
    const execution = error.execution || {};
    elements.clearResultsButton.hidden = false;
    elements.resultOutput.hidden = false;
    elements.resultMeta.textContent = `SQLite báo lỗi · ${formatDuration(execution.durationMs)}`;
    const hint = getSqlErrorHint(error.message || String(error));
    elements.resultOutput.innerHTML = `
      <article class="execution-summary error">
        <span aria-hidden="true">!</span>
        <div>
          <strong>Không thể thực thi câu lệnh</strong>
          <p>${escapeHtml(error.message || String(error))}</p>
        </div>
      </article>
      ${hint ? `<div class="error-hint"><strong>Gợi ý sửa:</strong><span>${escapeHtml(hint)}</span></div>` : ""}
      <details class="failed-sql" open>
        <summary>SQL gây lỗi</summary>
        <pre><code>${escapeHtml(sql)}</code></pre>
      </details>`;
  }

  function clearResults() {
    state.lastExecution = null;
    elements.resultOutput.innerHTML = "";
    elements.resultOutput.hidden = true;
    elements.clearResultsButton.hidden = true;
    elements.resultMeta.textContent = "Chưa chạy câu lệnh";
  }

  function csvCell(value) {
    if (value === null || value === undefined) return "";
    const text = value instanceof Uint8Array ? `[BLOB ${value.byteLength} bytes]` : String(value);
    return `"${text.replaceAll('"', '""')}"`;
  }

  function downloadCsv(index) {
    const result = state.lastExecution?.results?.[index];
    if (!result) return;
    const lines = [result.columns.map(csvCell).join(","), ...result.values.map((row) => row.map(csvCell).join(","))];
    const blob = new Blob(["\uFEFF", lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    downloadBlob(blob, `${sanitizeFileName(state.workspace.currentName)}-ket-qua-${index + 1}.csv`);
  }

  function sanitizeFileName(value) {
    return String(value || "database").trim().replace(/[^\p{L}\p{N}._-]+/gu, "-").replace(/^-+|-+$/g, "") || "database";
  }

  function downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    global.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function syncAfterSql(previousDatabaseName, options = {}) {
    const databaseChanged = previousDatabaseName !== state.workspace.currentName;
    await refreshDatabaseList();
    await refreshSchema({
      newDatabase: databaseChanged,
      preserveBlocks: databaseChanged && options.preserveBlocks,
      impactRevision: options.impactRevision,
    });
    if (databaseChanged) {
      loadHistory();
      saveEditorNow(state.workspace.currentName);
    }
    return databaseChanged;
  }

  async function executeSql(sql, source = "editor") {
    const command = String(sql || "").trim();
    if (!command) {
      showToast("Hãy nhập câu lệnh SQL trước khi chạy.", "error");
      return null;
    }
    if (state.busy) return null;

    setBusy(true);
    setSaveState("Đang thực thi…", "saving");
    const previousDatabaseName = state.workspace.currentName;
    const impactRevision = source === "blocks" ? blockImpact.revision : undefined;
    try {
      if (source === "blocks" && !blockImpact.preview) {
        global.clearTimeout(blockImpact.timer);
        await loadBlockImpact(blockImpact.steps, impactRevision);
      }
      const execution = await state.workspace.execute(command);
      renderExecution(execution);
      await syncAfterSql(previousDatabaseName, { preserveBlocks: source === "blocks", impactRevision });
      if (impactRevision === blockImpact.revision && blockImpact.preview) {
        elements.blockImpactBadge.textContent = "Đã chạy SQL";
        elements.blockImpactBadge.title = "Đang giữ bản xem trước của lần chạy vừa rồi";
      }
      addHistory(command, execution);
      if (execution.transactionOpen) setSaveState("Transaction chưa lưu", "warning");
      else setSaveState("Đã lưu", "saved");
      showToast(source === "blocks" ? "Đã chạy câu lệnh từ các khối." : "SQLite đã thực thi thành công.", "success");
      return execution;
    } catch (error) {
      renderExecutionError(error, command);
      try {
        await syncAfterSql(previousDatabaseName, { preserveBlocks: source === "blocks" });
      } catch (syncError) {
        console.error("Không thể đồng bộ giao diện sau khi chạy SQL.", syncError);
      }
      addHistory(command, error.execution, error);
      elements.transactionBadge.hidden = !state.workspace.getStatus().transactionOpen;
      setSaveState(state.workspace.getStatus().transactionOpen ? "Transaction chưa lưu" : "Không có thay đổi", state.workspace.getStatus().transactionOpen ? "warning" : "saved");
      showToast(error.message || "Câu lệnh SQL có lỗi.", "error");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function runEditor() {
    saveEditorNow();
    const selection = getEditorSelection();
    return executeSql(selection.sql, "editor");
  }

  async function guardOpenTransaction(actionLabel) {
    if (!state.workspace.getStatus().transactionOpen) return true;
    const accepted = global.confirm(`Database đang có transaction chưa COMMIT. Bạn có muốn ROLLBACK rồi ${actionLabel} không?`);
    if (!accepted) return false;
    await state.workspace.rollbackOpenTransaction();
    setSaveState("Đã rollback", "saved");
    return true;
  }

  async function switchDatabase(name) {
    if (!name || name === state.workspace.currentName) return;
    const previous = state.workspace.currentName;
    try {
      if (!(await guardOpenTransaction("chuyển database"))) {
        elements.databaseSelect.value = previous;
        return;
      }
      saveEditorNow(previous);
      setSaveState("Đang mở database…", "saving");
      await state.workspace.switchDatabase(name);
      clearResults();
      await refreshWorkspace();
      showToast(`Đã mở database “${name}”.`, "success");
    } catch (error) {
      elements.databaseSelect.value = previous;
      setSaveState("Không thể chuyển", "warning");
      showToast(error.message, "error");
    }
  }

  async function createDatabaseFromDialog(event) {
    event.preventDefault();
    if (!elements.databaseForm.reportValidity()) return;
    const name = elements.databaseNameInput.value;
    const starter = new FormData(elements.databaseForm).get("starter");
    elements.confirmCreateDatabaseButton.disabled = true;
    try {
      saveEditorNow();
      const createdName = await state.workspace.createDatabase(name, { sample: starter === "sample" });
      await state.workspace.switchDatabase(createdName);
      closeDialog(elements.databaseDialog);
      elements.databaseForm.reset();
      clearResults();
      await refreshWorkspace();
      showToast(`Đã tạo database “${createdName}”.`, "success");
    } catch (error) {
      showToast(error.message, "error");
      elements.databaseNameInput.focus();
    } finally {
      elements.confirmCreateDatabaseButton.disabled = false;
    }
  }

  async function renameDatabase() {
    if (!(await guardOpenTransaction("đổi tên"))) return;
    const oldName = state.workspace.currentName;
    const newName = global.prompt("Tên mới cho database:", oldName);
    if (newName === null || newName.trim() === oldName) return;
    try {
      saveEditorNow(oldName);
      const renamed = await state.workspace.renameDatabase(newName);
      state.builder.renameDatabase(oldName, renamed);
      const editorContent = safeGet(editorStorageKey(oldName));
      if (editorContent !== null) {
        safeSet(editorStorageKey(renamed), editorContent);
        safeRemove(editorStorageKey(oldName));
      }
      const historyContent = safeGet(`${HISTORY_PREFIX}${oldName}`);
      if (historyContent !== null) {
        safeSet(`${HISTORY_PREFIX}${renamed}`, historyContent);
        safeRemove(`${HISTORY_PREFIX}${oldName}`);
      }
      await refreshWorkspace({ loadEditor: false });
      showToast(`Đã đổi tên thành “${renamed}”.`, "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  async function deleteDatabase() {
    const name = state.workspace.currentName;
    if (!(await guardOpenTransaction("xóa database"))) return;
    if (!global.confirm(`Xóa database “${name}” khỏi trình duyệt này? Hành động này không thể hoàn tác nếu bạn chưa xuất file sao lưu.`)) return;
    try {
      await state.workspace.deleteDatabase(name);
      safeRemove(editorStorageKey(name));
      safeRemove(`${HISTORY_PREFIX}${name}`);
      clearResults();
      await refreshWorkspace();
      showToast(`Đã xóa database “${name}”.`, "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  async function importDatabase(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    document.querySelector(".database-more")?.removeAttribute("open");
    if (!file) return;
    try {
      if (!(await guardOpenTransaction("nhập database"))) return;
      setSaveState("Đang kiểm tra file…", "saving");
      const bytes = await file.arrayBuffer();
      const name = await state.workspace.importDatabase(file.name, bytes);
      saveEditorNow();
      await state.workspace.switchDatabase(name);
      clearResults();
      await refreshWorkspace();
      showToast(`Đã nhập và mở “${name}”.`, "success");
    } catch (error) {
      setSaveState("File không hợp lệ", "warning");
      showToast(`Không thể nhập database: ${error.message}`, "error");
    }
  }

  async function exportDatabase() {
    try {
      const bytes = await state.workspace.exportCurrent();
      const blob = new Blob([bytes], { type: "application/x-sqlite3" });
      downloadBlob(blob, `${sanitizeFileName(state.workspace.currentName)}.sqlite`);
      showToast("Đã xuất file SQLite để sao lưu.", "success");
    } catch (error) {
      showToast(error.message, "error");
    }
  }

  function bindUiEvents() {
    elements.blockImpactStep.addEventListener("change", () => {
      blockImpact.selected = elements.blockImpactStep.value;
      renderBlockImpact();
    });
    elements.blockDiagramColumns.addEventListener("click", (event) => {
      const card = event.target.closest("[data-diagram-table]");
      if (card && blockGraph) chooseBlockDiagramData(blockGraph.tables[Number(card.dataset.diagramTable)].name);
    });
    elements.blockDiagramResultButton.addEventListener("click", () => chooseBlockDiagramData(null));
    document.querySelectorAll("[data-mode-tab]").forEach((button) => {
      button.addEventListener("click", () => setMode(button.dataset.modeTab));
    });
    document.querySelectorAll("[data-side-tab]").forEach((button) => {
      button.addEventListener("click", () => setSideTab(button.dataset.sideTab));
    });

    elements.explorerToggleButton.addEventListener("click", () => setExplorerOpen(elements.databaseExplorer.hidden));
    elements.collapseExplorerButton.addEventListener("click", () => setExplorerOpen(false));
    elements.schemaDiagramButton.addEventListener("click", openSchemaDiagram);
    bindDiagramDrag();
    elements.diagramColumns.addEventListener("click", (event) => {
      if (event.detail && diagram.suppressClick) {
        diagram.suppressClick = false;
        return;
      }
      const card = event.target.closest("[data-diagram-table]");
      if (card) selectDiagramTable(diagram.tables[Number(card.dataset.diagramTable)].name);
    });
    elements.diagramPrevious.addEventListener("click", () => {
      diagram.offset -= DIAGRAM_PAGE_SIZE;
      renderDiagramPage();
      if (elements.diagramPrevious.disabled) elements.diagramNext.focus();
    });
    elements.diagramNext.addEventListener("click", () => {
      diagram.offset += DIAGRAM_PAGE_SIZE;
      renderDiagramPage();
      if (elements.diagramNext.disabled) elements.diagramPrevious.focus();
    });
    if (typeof global.ResizeObserver === "function") {
      new global.ResizeObserver(drawBlockDiagramLinks).observe(elements.blockDiagramStage);
      new global.ResizeObserver(() => {
        if (!elements.schemaDiagram.open) return;
        const stage = elements.diagramStage.getBoundingClientRect();
        elements.diagramColumns.querySelectorAll("[data-diagram-table]").forEach((card) => {
          const position = diagramPositions.get(card);
          if (position) moveDiagramCard(card, position.x, position.y, stage);
        });
        drawDiagramLinks();
      }).observe(elements.diagramStage);
    }
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && !elements.databaseExplorer.hidden && !document.querySelector("dialog[open]")) {
        setExplorerOpen(false);
      }
    });

    elements.openHelpButton.addEventListener("click", () => openDialog(elements.helpDialog));
    elements.newDatabaseButton.addEventListener("click", () => {
      elements.databaseNameInput.value = "";
      openDialog(elements.databaseDialog);
      global.setTimeout(() => elements.databaseNameInput.focus(), 0);
    });
    elements.databaseForm.addEventListener("submit", createDatabaseFromDialog);
    elements.databaseSelect.addEventListener("change", () => switchDatabase(elements.databaseSelect.value));
    elements.renameDatabaseButton.addEventListener("click", () => {
      elements.renameDatabaseButton.closest("details")?.removeAttribute("open");
      renameDatabase();
    });
    elements.deleteDatabaseButton.addEventListener("click", () => {
      elements.deleteDatabaseButton.closest("details")?.removeAttribute("open");
      deleteDatabase();
    });
    elements.importDatabaseInput.addEventListener("change", importDatabase);
    elements.exportDatabaseButton.addEventListener("click", exportDatabase);

    elements.sqlEditor.addEventListener("input", () => {
      updateEditorStatus();
      queueEditorSave();
    });
    ["select", "keyup", "mouseup"].forEach((eventName) => elements.sqlEditor.addEventListener(eventName, updateEditorStatus));
    elements.sqlEditor.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        runEditor();
      }
      if (event.key === "Tab") {
        event.preventDefault();
        const start = elements.sqlEditor.selectionStart;
        const end = elements.sqlEditor.selectionEnd;
        elements.sqlEditor.setRangeText("  ", start, end, "end");
        queueEditorSave();
        updateEditorStatus();
      }
    });
    elements.runEditorButton.addEventListener("click", runEditor);
    elements.clearEditorButton.addEventListener("click", () => setEditorSql(""));
    elements.insertTemplateButton.addEventListener("click", () => {
      const template = getTemplate(elements.templateSelect.value);
      if (!template) return showToast("Hãy chọn một mẫu SQL.", "error");
      setEditorSql(template);
      showToast("Đã nạp mẫu; bạn có thể sửa trước khi chạy.", "success");
    });
    elements.templateSelect.addEventListener("change", () => {
      elements.insertTemplateButton.disabled = !elements.templateSelect.value;
    });
    elements.explainButton.addEventListener("click", () => {
      const sql = getEditorSelection().sql.trim().replace(/;\s*$/, "");
      if (!sql) return showToast("Hãy nhập một truy vấn cần phân tích.", "error");
      executeSql(`EXPLAIN QUERY PLAN ${sql};`, "editor");
    });

    elements.refreshSchemaButton.addEventListener("click", async () => {
      await refreshSchema();
      showToast("Đã làm mới schema.", "success");
    });
    elements.schemaSearchInput.addEventListener("input", applySchemaSearch);
    elements.schemaTree.addEventListener("click", (event) => {
      const preview = event.target.closest("[data-preview-object]");
      const insert = event.target.closest("[data-insert-identifier]");
      const emptyTemplate = event.target.closest("[data-empty-template]");
      const emptyBlock = event.target.closest("[data-empty-block]");
      if (preview) {
        const sql = `SELECT *\nFROM ${quoteIdentifier(preview.dataset.previewObject)}\nLIMIT 100;`;
        setEditorSql(sql);
        executeSql(sql, "schema");
      } else if (insert) {
        insertAtCursor(quoteIdentifier(insert.dataset.insertIdentifier));
      } else if (emptyTemplate) {
        elements.templateSelect.value = emptyTemplate.dataset.emptyTemplate;
        setEditorSql(getTemplate(emptyTemplate.dataset.emptyTemplate));
      } else if (emptyBlock) {
        setMode("blocks");
        state.builder.addBlock(emptyBlock.dataset.emptyBlock);
      }
    });

    elements.historyList.addEventListener("click", (event) => {
      const button = event.target.closest("[data-history-id]");
      const entry = state.history.find((item) => item.id === button?.dataset.historyId);
      if (entry) setEditorSql(entry.sql);
    });
    elements.clearHistoryButton.addEventListener("click", () => {
      state.history = [];
      safeRemove(historyStorageKey());
      renderHistory();
      showToast("Đã xóa lịch sử của database này.", "success");
    });

    elements.clearResultsButton.addEventListener("click", () => {
      clearResults();
      elements.resultsTitle.focus();
    });
    elements.resultOutput.addEventListener("click", (event) => {
      const button = event.target.closest("[data-download-csv]");
      if (button) downloadCsv(Number(button.dataset.downloadCsv));
    });

    document.querySelectorAll("dialog").forEach((dialog) => {
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) {
          const rect = dialog.getBoundingClientRect();
          const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
          if (!inside) closeDialog(dialog);
        }
      });
    });
  }

  async function initialize() {
    cacheElements();
    restoreExplorerVisibility();
    bindUiEvents();
    elements.insertTemplateButton.disabled = true;

    try {
      state.workspace = new global.SQLiteLab.SQLiteWorkspace({ wasmPath: "vendor/" });
      await state.workspace.initialize();
      state.schema = state.workspace.getSchema();

      state.builder = new global.SqlBlockBuilder({
        onRun: (sql) => executeSql(sql, "blocks"),
        onPreviewChange: queueBlockImpact,
        onSendToEditor: (sql) => {
          setEditorSql(sql);
          showToast("Đã đưa câu lệnh sang SQL Editor.", "success");
        },
        onToast: showToast,
      });
      state.builder.init();
      await refreshWorkspace();

      elements.loadingScreen.classList.add("is-hidden");
      global.setTimeout(() => { elements.loadingScreen.hidden = true; }, 360);
      document.documentElement.dataset.appReady = "true";
      document.dispatchEvent(new CustomEvent("sql-studio-ready"));
      resolveReady({ workspace: state.workspace, builder: state.builder });
    } catch (error) {
      console.error(error);
      setRuntimeStatus("SQLite không khởi động", "error");
      elements.loadingScreen.innerHTML = `
        <div class="loading-card loading-error">
          <strong>Không thể khởi động SQLite</strong>
          <span>${escapeHtml(error.message || String(error))}</span>
          <button class="button button-primary" type="button" onclick="location.reload()">Tải lại trang</button>
        </div>`;
      document.documentElement.dataset.appReady = "error";
      rejectReady(error);
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initialize, { once: true });
  else initialize();
})(globalThis);
