document.getElementById('open').onclick = async () => {
  const api = globalThis.browser || globalThis.chrome;
  await api.tabs.create({url: api.runtime.getURL('app.html')});
  window.close();
};
