/**
 * Pure generator for Glance's main-world browser fingerprint defense script.
 * Mitigates canvas, WebGL vendor/renderer, and hardware-entropy fingerprinting
 * while preserving normal site rendering and zero Electron privilege leakage.
 */
export function buildFingerprintDefenseScript(noiseDelta = 3): string {
  const safeDelta = ((Math.abs(Math.floor(noiseDelta)) % 5) + 1);
  return `(() => {
    if (window.__glanceFpApplied) return;
    window.__glanceFpApplied = true;

    // 1. Normalize hardware entropy hints to common baseline values
    const defineRO = (obj, prop, val) => {
      try {
        Object.defineProperty(obj, prop, { get: () => val, configurable: true });
      } catch {}
    };
    defineRO(Navigator.prototype, 'hardwareConcurrency', 8);
    if ('deviceMemory' in Navigator.prototype) {
      defineRO(Navigator.prototype, 'deviceMemory', 8);
    }

    // 2. Mask WebGL UNMASKED_VENDOR_WEBGL (0x9245) & UNMASKED_RENDERER_WEBGL (0x9246)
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

    // 3. Apply subtle deterministic per-tab pixel jitter on Canvas readback APIs
    const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    const applyJitter = (data) => {
      const step = Math.max(1, Math.floor(data.length / 64));
      for (let i = 0; i < data.length; i += step) {
        data[i] = data[i] ^ ${safeDelta};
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
}
