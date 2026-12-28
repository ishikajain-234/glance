/**
 * Pure generator for Glance's main-world browser fingerprint defense script.
 * Mitigates canvas, WebGL vendor/renderer, and hardware-entropy fingerprinting
 * while preserving normal site rendering and zero Electron privilege leakage.
 */
export function buildFingerprintDefenseScript(noiseDelta = 3): string {
  const safeDelta = ((Math.abs(Math.floor(noiseDelta)) % 5) + 1);
  return `(() => {
    const patchWin = (win) => {
      if (!win || win.__glanceFpApplied) return;
      win.__glanceFpApplied = true;

      const defineRO = (obj, prop, val) => {
        try {
          Object.defineProperty(obj, prop, { get: () => val, configurable: true });
        } catch {}
      };
      if (win.Navigator && win.Navigator.prototype) {
        defineRO(win.Navigator.prototype, 'hardwareConcurrency', 8);
        if ('deviceMemory' in win.Navigator.prototype) {
          defineRO(win.Navigator.prototype, 'deviceMemory', 8);
        }
      }
      if (win.Screen && win.Screen.prototype) {
        defineRO(win.Screen.prototype, 'colorDepth', 24);
        defineRO(win.Screen.prototype, 'pixelDepth', 24);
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
      patchWebGL(win.WebGLRenderingContext);
      patchWebGL(win.WebGL2RenderingContext);

      if (win.CanvasRenderingContext2D && win.HTMLCanvasElement) {
        const origGetImageData = win.CanvasRenderingContext2D.prototype.getImageData;
        const applyJitter = (data) => {
          const step = Math.max(1, Math.floor(data.length / 64));
          for (let i = 0; i < data.length; i += step) {
            data[i] = data[i] ^ ${safeDelta};
          }
        };
        win.CanvasRenderingContext2D.prototype.getImageData = function(sx, sy, sw, sh, settings) {
          const img = origGetImageData.call(this, sx, sy, sw, sh, settings);
          applyJitter(img.data);
          return img;
        };

        const origToDataURL = win.HTMLCanvasElement.prototype.toDataURL;
        win.HTMLCanvasElement.prototype.toDataURL = function(...args) {
          try {
            const ctx = this.getContext('2d');
            if (ctx && this.width > 0 && this.height > 0 && this.width <= 1024 && this.height <= 1024) {
              const clone = win.document.createElement('canvas');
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
      }

      // Close same-origin iframe bypasses
      if (win.HTMLIFrameElement && win.HTMLIFrameElement.prototype) {
        const cwDesc = Object.getOwnPropertyDescriptor(win.HTMLIFrameElement.prototype, 'contentWindow');
        if (cwDesc && cwDesc.get) {
          Object.defineProperty(win.HTMLIFrameElement.prototype, 'contentWindow', {
            get() {
              const sub = cwDesc.get.call(this);
              try { if (sub && sub.Navigator) patchWin(sub); } catch {}
              return sub;
            },
            configurable: true,
          });
        }
      }
    };
    patchWin(window);
  })();`;
}
