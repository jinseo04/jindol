const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage, safeStorage, shell } = require('electron');
const { createGoogleService } = require('./src/google/service');
const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { createStore } = require('./src/core/store');
const { createReminderEngine } = require('./src/core/reminders');
const { createApiServer, startApiServer } = require('./src/server/api');

const DATA_DIR = path.join(__dirname, 'data');
const CONNECTION_FILE = path.join(DATA_DIR, 'connection.json');

let win = null;
let tray = null;
let quitting = false;
let google = null;
const missed = [];

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('com.jindol.assistant');
  app.on('second-instance', showWindow);
  app.whenReady().then(start);
  app.on('before-quit', () => {
    quitting = true;
    if (google) google.stop();
    try {
      fs.unlinkSync(CONNECTION_FILE);
    } catch {}
  });
  // 창을 모두 닫아도 트레이에 남는다
  app.on('window-all-closed', () => {});
}

// 문제가 생겼을 때 원인을 볼 수 있게 data/app.log에 짧게 남긴다
function logLine(msg) {
  try {
    fs.appendFileSync(path.join(DATA_DIR, 'app.log'), `${new Date().toISOString()} ${msg}\n`);
  } catch {}
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function notifyUser(n) {
  if (n.missed) missed.push(n);
  const toast = new Notification({ title: n.title, body: n.missed ? `놓친 알림 · ${n.body}` : n.body });
  toast.on('click', showWindow);
  toast.show();
  if (n.missed && win) win.webContents.send('data-changed');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1200,
    height: 800,
    title: '일정 비서',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      win.hide();
    }
  });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png')));
  tray.setToolTip('일정 비서');
  const build = () => {
    const g = google ? google.getStatus() : { connected: false };
    return Menu.buildFromTemplate([
      { label: '열기', click: showWindow },
      g.connected
        ? { label: 'Google 연결 해제', click: () => google.disconnect() }
        : { label: 'Google 연결', click: () => google.connect().catch((e) => reportError(e)) },
      { label: '지금 동기화', enabled: g.connected && !g.syncing, click: () => google.syncNow() },
      { type: 'separator' },
      {
        label: 'Windows 시작 시 자동 실행',
        type: 'checkbox',
        checked: app.getLoginItemSettings().openAtLogin,
        click: (item) =>
          app.setLoginItemSettings({ openAtLogin: item.checked, path: process.execPath, args: [app.getAppPath()] }),
      },
      { type: 'separator' },
      { label: '종료', click: () => app.quit() },
    ]);
  };
  refreshTrayMenu = () => tray.setContextMenu(build());
  refreshTrayMenu();
  tray.on('click', showWindow);
}

let refreshTrayMenu = () => {};

function reportError(e) {
  new Notification({ title: 'Google 연결 실패', body: e.message }).show();
}

async function start() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const store = createStore(path.join(DATA_DIR, 'store.json'));
  const refreshUi = () => {
    if (win && !win.isDestroyed()) win.webContents.send('data-changed');
  };
  // 사용자가 직접 바꾼 경우(앱 화면, CLI): 화면을 새로 그리고 잠시 뒤 Google과 동기화한다
  const changed = () => {
    refreshUi();
    if (google) google.scheduleSync();
  };

  google = createGoogleService({
    store,
    dataDir: DATA_DIR,
    crypto: {
      isAvailable: () => safeStorage.isEncryptionAvailable(),
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    },
    openUrl: (url) => shell.openExternal(url),
    onStatus: (s) => {
      if (win && !win.isDestroyed()) win.webContents.send('sync-status', s);
      refreshTrayMenu();
    },
    onDataChanged: refreshUi,
  });

  const server = createApiServer({ store, token: crypto.randomBytes(24).toString('hex'), onChange: changed });
  await startApiServer(server, { preferredPort: 47821, connectionFile: CONNECTION_FILE });

  const handlers = {
    listEvents: (range) => store.listEvents(range || {}),
    addEvent: (input) => store.addEvent(input),
    updateEvent: (id, patch) => store.updateEvent(id, patch),
    deleteEvent: (id) => store.deleteEvent(id),
    listTodos: (opts) => store.listTodos(opts || {}),
    addTodo: (input) => store.addTodo(input),
    updateTodo: (id, patch) => store.updateTodo(id, patch),
    deleteTodo: (id) => store.deleteTodo(id),
    getMissed: () => [...missed],
    clearMissed: () => {
      missed.length = 0;
    },
    getSyncStatus: () => google.getStatus(),
    connectGoogle: () => google.connect(),
    disconnectGoogle: () => google.disconnect(),
    syncNow: () => google.syncNow(),
  };
  const NO_CHANGE = new Set(['getMissed', 'clearMissed', 'getSyncStatus', 'connectGoogle', 'disconnectGoogle', 'syncNow']);
  ipcMain.handle('app:call', async (_event, name, ...args) => {
    if (!Object.hasOwn(handlers, name)) throw new Error(`알 수 없는 호출: ${name}`);
    const result = await handlers[name](...args);
    if (!name.startsWith('list') && !NO_CHANGE.has(name)) changed();
    return result;
  });

  createWindow();
  createTray();
  createReminderEngine({ store, notify: notifyUser }).start();
  logLine(
    `시작: Google 연결=${google.getStatus().connected}, 암호화 사용 가능=${safeStorage.isEncryptionAvailable()}, 토큰 파일=${fs.existsSync(path.join(DATA_DIR, 'google-token.json'))}`
  );
  google.start();
}
