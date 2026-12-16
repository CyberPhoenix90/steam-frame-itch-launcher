const canvas = document.querySelector('canvas'), gl = canvas.getContext('webgl2');
canvas.width = innerWidth; canvas.height = innerHeight;
const info = gl?.getExtension('WEBGL_debug_renderer_info');
const runs = Number(localStorage.runs ?? 0) + 1; localStorage.runs = runs;
window.report = { runs, isolated: crossOriginIsolated, threads: typeof SharedArrayBuffer === 'function', webgl2: !!gl, renderer: info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL), frames: 0 };
(function draw(t) {
  if (gl) { gl.clearColor(.1, .3 + .2 * Math.sin(t / 500), .5, 1); gl.clear(gl.COLOR_BUFFER_BIT); }
  report.frames++; document.querySelector('pre').textContent = 'itch-frame browser test\n' + JSON.stringify(report, null, 2);
  requestAnimationFrame(draw);
})(0);
