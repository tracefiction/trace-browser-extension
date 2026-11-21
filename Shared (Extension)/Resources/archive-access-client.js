(() => {
  const promiseApi = typeof browser !== "undefined";
  const extension = promiseApi ? browser : chrome;
  let popupPort;
  const call = (target, method, args) => {
    try {
      if (promiseApi) return Promise.resolve(target[method](...args));
      return new Promise((resolve, reject) => target[method](...args, value => {
        if (extension.runtime.lastError) reject(new Error(extension.runtime.lastError.message));
        else resolve(value);
      }));
    } catch (error) { return Promise.reject(error); }
  };
  globalThis.TraceArchiveAccess = Object.freeze({
    watchPopup: () => {
      if (!/^(?:moz|chrome)-extension:\/\//.test(extension.runtime.getURL?.("") || "")) return;
      let closed = false;
      window.addEventListener("pagehide", () => { closed = true; }, { once: true });
      const connect = () => {
        if (closed) return;
        popupPort = extension.runtime.connect({ name: "trace-archive-access-popup" });
        popupPort.onDisconnect.addListener(() => {
          popupPort = null;
          if (!closed) setTimeout(connect, 1000);
        });
      };
      connect();
    },
    read: () => call(extension.runtime, "sendMessage", [{ type: "TRACE_ARCHIVE_HOST_ACCESS_GET" }]),
    request: () => {
      const origins = [...new Set(extension.runtime.getManifest().host_permissions || [])];
      return call(extension.permissions, "request", [{ origins }]);
    },
    onChanged: listener => extension.runtime.onMessage?.addListener(message => {
      if (message?.type === "TRACE_ARCHIVE_HOST_ACCESS_CHANGED") listener(message.access);
    }),
  });
})();
