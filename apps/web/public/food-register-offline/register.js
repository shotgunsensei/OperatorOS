(() => {
  'use strict';
  const version = document.documentElement.dataset.registerShell;
  const shell = new URL('./index.html', location.href);
  const worker = new URL('./sw.js', shell);
  const scope = new URL('./', shell);
  const status = document.querySelector('[role="status"]');
  const unavailable = () => { status.textContent = 'Offline screen not prepared'; };
  if (!isSecureContext || !('serviceWorker' in navigator) || location.href !== shell.href) {
    unavailable();
    return;
  }
  let requestNumber = 0;
  const verify = () => {
    const controller = navigator.serviceWorker.controller;
    const request = ++requestNumber;
    if (!controller || controller.scriptURL !== worker.href) { unavailable(); return; }
    // Say "verified" only after this controlling worker confirms every pin.
    status.textContent = 'Checking offline screen';
    const channel = new MessageChannel();
    const finish = (verified) => {
      channel.port1.close();
      if (request !== requestNumber) return;
      if (verified && navigator.serviceWorker.controller === controller) {
        status.textContent = 'Offline screen verified';
      } else unavailable();
    };
    const timeout = setTimeout(() => finish(false), 3000);
    channel.port1.onmessage = ({ data }) => {
      clearTimeout(timeout);
      finish(data?.version === version && data?.verified === true);
    };
    try { controller.postMessage({ type:'verify-food-register-shell', version }, [channel.port2]); }
    catch { clearTimeout(timeout); finish(false); }
  };
  navigator.serviceWorker.addEventListener('controllerchange', verify);
  window.addEventListener('online', verify);
  window.addEventListener('offline', verify);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) verify(); });
  const install = async () => {
    if (navigator.serviceWorker.controller) {
      verify();
      return;
    }
    try {
      const registration = await navigator.serviceWorker.register(worker.href, {
        scope:scope.href, updateViaCache:'none',
      });
      const watch = () => {
        const candidate = registration.installing;
        if (!candidate) return;
        candidate.addEventListener('statechange', () => {
          if (candidate.state === 'redundant' && !navigator.serviceWorker.controller) unavailable();
        });
      };
      registration.addEventListener('updatefound', watch);
      watch();
      if (navigator.serviceWorker.controller) verify();
      else if (!registration.installing && !registration.active) unavailable();
    } catch { unavailable(); }
  };
  void install();
})();
