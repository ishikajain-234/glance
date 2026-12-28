/**
 * Zero-privilege sandboxed preload for web tabs when Fingerprint Shield is enabled.
 * IMPORTANT: Electron `sandbox: true` allows ONLY `require('electron')` — zero relative requires,
 * zero ipcRenderer, and zero Node/Electron symbols exposed to the webpage.
 */
import { webFrame } from 'electron';

const noiseDelta = ((Date.now() ^ Math.floor(Math.random() * 97)) % 5) + 1;

const MAIN_WORLD_DEFENSE = `(() => {
  if (window.__glanceFpApplied) return;
  window.__glanceFpApplied = true;

  const defineRO = (obj, prop, val) => {
    try {
      Object.defineProperty(obj, prop, { get: () => val, configurable: true });
    } catch {}
  };
  defineRO(Navigator.prototype, 'hardwareConcurrency', 8);
  if ('deviceMemory' in Navigator.prototype) {
    defineRO(Navigator.prototype, 'deviceMemory', 8);
  }

  const patchWebGL = (Ctor) => {
    if (!Ctor || !Ctor.prototype || !Ctor.prototype.getParameter) return;
    const origGet = Ctor.prototype.getParameter;
    Ctor.prototype.getParameter = function(param) {
      if (param === 0x9245) return 'Glance Privacy WebGL';
      if (param === 0x9246) return 'ANGLE (Privacy, Standard GPU, OpenGL 4.1)';
      return origGet.call(this, param);
    };
  };
  patchWebGL(window.WebGLRenderingContext);
  patchWebGL(window.WebGL2RenderingContext);

  const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
  const applyJitter = (data) => {
    const step = Math.max(1, Math.floor(data.length / 64));
    for (let i = 0; i < data.length; i += step) {
      data[i] = data[i] ^ ${noiseDelta};
    }
  };
  CanvasRenderingContext2D.prototype.getImageData = function(sx, sy, sw, sh, settings) {
    const img = origGetImageData.call(this, sx, sy, sw, sh, settings);
    applyJitter(img.data);
    return img;
  };

  const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
  HTMLCanvasElement.prototype.toDataURL = function(...args) {
    try {
      const ctx = this.getContext('2d');
      if (ctx && this.width > 0 && this.height > 0 && this.width <= 1024 && this.height <= 1024) {
        const clone = document.createElement('canvas');
        clone.width = this.width;
        clone.height = this.height;
        const c2 = clone.getContext('2d');
        if (c2) {
          c2.drawImage(this, 0, 0);
          const img = origGetImageData.call(c2, 0, 0, clone.width, clone.height);
          applyJitter(img.data);
          c2.putImageData(img, 0, 0);
          return origToDataURL.apply(clone, args);
        }
      }
    } catch {}
    return origToDataURL.apply(this, args);
  };
})();`;

void webFrame.executeJavaScript(MAIN_WORLD_DEFENSE);
