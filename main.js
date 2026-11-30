const { app, BrowserWindow, Tray, Menu, Notification, ipcMain, nativeImage } = require('electron');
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
const missed = [];

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.setAppUserModelId('com.jindol.assistant');
  app.on('second-instance', showWindow);
  app.whenReady().then(start);
  app.on('before-quit', () => {
    quitting = true;
    try {
      fs.unlinkSync(CONNECTION_FILE);
    } catch {}
  });
  // 창을 모두 닫아도 트레이에 남는다
  app.on('window-all-closed', () => {});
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
  const build = () =>
    Menu.buildFromTemplate([
      { label: '열기', click: showWindow },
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
  tray.setContextMenu(build());
  tray.on('click', showWindow);
}

async function start() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const store = createStore(path.join(DATA_DIR, 'store.json'));
  const changed = () => {
    if (win && !win.isDestroyed()) win.webContents.send('data-changed');
  };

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
  };
  ipcMain.handle('app:call', (_event, name, ...args) => {
    if (!Object.hasOwn(handlers, name)) throw new Error(`알 수 없는 호출: ${name}`);
    const result = handlers[name](...args);
    if (!name.startsWith('list') && name !== 'getMissed' && name !== 'clearMissed') changed();
    return result;
  });

  createWindow();
  createTray();
  createReminderEngine({ store, notify: notifyUser }).start();
}
