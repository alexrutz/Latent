/*
 * latent-sdk.js — the bridge between a module page and Latent.
 *
 * Include it in a module page with:
 *
 *   <script src="/modules/sdk/latent-sdk.js"></script>
 *
 * and then, after `await latent.ready()`, call `latent.gallery.list()`,
 * `latent.jobs.submit(…)` and the rest (see latent-sdk.d.ts and MODULES.md).
 *
 * The page runs in a sealed frame: it cannot reach Latent's API itself. Every
 * call here is a message to Latent's page, which makes the call for the module
 * and answers; Latent checks each one against the permissions in the module's
 * latent-module.json. Errors and latent.log() lines are passed on to Latent,
 * where Settings → Modules → Log (and the developer API) can read them.
 */
(function () {
  'use strict';
  if (window.latent) return;

  var pending = new Map();
  var nextId = 1;
  var context = null;
  var waiting = [];

  function post(message) {
    message.latent = 1;
    // The frame has no origin of its own, so there is no narrower target to name.
    window.parent.postMessage(message, '*');
  }

  function call(method, params) {
    return new Promise(function (resolve, reject) {
      var id = nextId++;
      pending.set(id, { resolve: resolve, reject: reject });
      post({ id: id, method: method, params: params || {} });
    });
  }

  function text(values) {
    return Array.prototype.map
      .call(values, function (value) {
        if (value instanceof Error) return value.stack || value.message;
        if (typeof value === 'string') return value;
        try {
          return JSON.stringify(value);
        } catch {
          return String(value);
        }
      })
      .join(' ');
  }

  /** Latent's colours as CSS variables, and plain defaults that use them. */
  function applyTheme(theme) {
    var root = document.documentElement;
    Object.keys(theme || {}).forEach(function (name) {
      root.style.setProperty(name, theme[name]);
    });
    if (document.documentElement.hasAttribute('data-latent-plain')) return;
    var style = document.createElement('style');
    style.setAttribute('data-latent-sdk', '');
    style.textContent =
      ':root{color-scheme:dark}' +
      'body{margin:0;padding:12px;background:var(--color-ink);color:var(--color-body);' +
      'font-family:var(--font-sans,system-ui,sans-serif);font-size:14px;line-height:1.45}' +
      'button{font:inherit;color:#fff;background:var(--color-accent);border:0;border-radius:8px;' +
      'padding:8px 12px;cursor:pointer}button:disabled{opacity:.5}' +
      'button.secondary{background:var(--color-surface-2);color:var(--color-body)}' +
      'input,textarea,select{font:inherit;color:var(--color-body);background:var(--color-surface-2);' +
      'border:1px solid var(--color-line);border-radius:8px;padding:8px 10px}' +
      'a{color:var(--color-accent-hi)}.muted{color:var(--color-muted)}' +
      '.card{background:var(--color-surface);border:1px solid var(--color-line);border-radius:12px;padding:12px}';
    document.head.insertBefore(style, document.head.firstChild);
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var message = event.data;
    if (!message || message.latent !== 1) return;
    if (message.type === 'context') {
      context = message.context;
      applyTheme(context.theme);
      waiting.splice(0).forEach(function (resolve) {
        resolve(context);
      });
      return;
    }
    var entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    if (message.error) entry.reject(new Error(message.error));
    else entry.resolve(message.result);
  });

  // What goes wrong on the page is passed on, so whoever is fixing it can read it.
  window.addEventListener('error', function (event) {
    call('log', {
      level: 'error',
      text:
        event.message + (event.filename ? ' (' + event.filename + ':' + event.lineno + ')' : ''),
    });
  });
  window.addEventListener('unhandledrejection', function (event) {
    call('log', { level: 'error', text: 'Unhandled: ' + text([event.reason]) });
  });
  ['warn', 'error'].forEach(function (level) {
    var original = console[level];
    console[level] = function () {
      call('log', { level: level, text: text(arguments) });
      return original.apply(console, arguments);
    };
  });

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  var latent = {
    /** Resolves with the context once Latent has answered: always await it first. */
    ready: function () {
      return context
        ? Promise.resolve(context)
        : new Promise(function (resolve) {
            waiting.push(resolve);
          });
    },
    /** The context, or null before `ready()` resolves. */
    context: function () {
      return context;
    },
    gallery: {
      list: function (options) {
        return call('gallery.list', options || {});
      },
      get: function (id) {
        return call('gallery.get', { id: id });
      },
      rate: function (id, rating, file) {
        return call('gallery.rate', { id: id, rating: rating, file: file });
      },
    },
    workflows: {
      list: function () {
        return call('workflows.list').then(function (answer) {
          return answer.workflows;
        });
      },
    },
    jobs: {
      submit: function (options) {
        return call('jobs.submit', options);
      },
      get: function (id) {
        return call('jobs.get', { id: id });
      },
      /** Ask again every `interval` ms until the job is done, failed or cancelled. */
      wait: function (id, options) {
        options = options || {};
        var interval = options.interval || 1500;
        var deadline = Date.now() + (options.timeout || 30 * 60 * 1000);
        function again() {
          return call('jobs.get', { id: id }).then(function (job) {
            if (options.onUpdate) options.onUpdate(job);
            if (
              job.status === 'completed' ||
              job.status === 'failed' ||
              job.status === 'cancelled'
            ) {
              return job;
            }
            if (Date.now() > deadline) throw new Error('The job did not finish in time.');
            return sleep(interval).then(again);
          });
        }
        return again();
      },
    },
    files: {
      sign: function (references) {
        return call('files.sign', { references: references }).then(function (answer) {
          return answer.files;
        });
      },
    },
    media: {
      /** Latent's own folder browser; resolves with the chosen file, or null. */
      pick: function (options) {
        return call('media.pick', options || {});
      },
    },
    storage: {
      get: function (key) {
        return call('storage.get', { key: key });
      },
      set: function (key, value) {
        return call('storage.set', { key: key, value: value });
      },
      remove: function (key) {
        return call('storage.remove', { key: key });
      },
      keys: function () {
        return call('storage.keys');
      },
    },
    llm: {
      ask: function (prompt, options) {
        options = options || {};
        return call('llm.ask', {
          prompt: prompt,
          system: options.system,
          maxTokens: options.maxTokens,
        });
      },
    },
    ui: {
      toast: function (message) {
        return call('ui.toast', { text: message });
      },
      /** Latent's own dialog: resolves true for OK, false for Cancel. */
      confirm: function (message) {
        return call('ui.confirm', { text: message });
      },
      /** Go to a screen of Latent's, like "/gallery". */
      open: function (path) {
        return call('ui.open', { path: path });
      },
    },
    log: function () {
      return call('log', { level: 'info', text: text(arguments) });
    },
  };

  window.latent = latent;
  post({ type: 'hello' });
})();
