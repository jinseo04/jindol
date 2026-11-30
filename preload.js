const { contextBridge, ipcRenderer } = require('electron');

const call = (name) => (...args) => ipcRenderer.invoke('app:call', name, ...args);

contextBridge.exposeInMainWorld('app', {
  listEvents: call('listEvents'),
  addEvent: call('addEvent'),
  updateEvent: call('updateEvent'),
  deleteEvent: call('deleteEvent'),
  listTodos: call('listTodos'),
  addTodo: call('addTodo'),
  updateTodo: call('updateTodo'),
  deleteTodo: call('deleteTodo'),
  getMissed: call('getMissed'),
  clearMissed: call('clearMissed'),
  getSyncStatus: call('getSyncStatus'),
  connectGoogle: call('connectGoogle'),
  disconnectGoogle: call('disconnectGoogle'),
  syncNow: call('syncNow'),
  onSyncStatus: (cb) => ipcRenderer.on('sync-status', (_e, status) => cb(status)),
  onChange: (cb) => ipcRenderer.on('data-changed', () => cb()),
});
