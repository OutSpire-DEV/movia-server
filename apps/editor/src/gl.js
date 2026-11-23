// 미리보기용 WebGL 보정기: 밝기·대비·채도·색온도·색조·바랜 느낌·비네트·LUT(세기)·크로마키.
// 서버 ffmpeg 필터(eq·colortemperature·hue·curves·vignette·lut3d·chromakey)와 같은 수식을 쓰려고 맞춰 둠(근사).
const VS = `attribute vec2 p; varying vec2 uv; void main(){ uv = p*0.5+0.5; uv.y = 1.0-uv.y; gl_Position = vec4(p,0.,1.); }`;
const FS = `precision mediump float; varying vec2 uv;
uniform sampler2D src, lutTex; uniform float bri, con, sat, temp, hue, fade, vig, lutAmt, lutSize, keyOn, keySim, keyBlend; uniform vec3 keyCol;
vec3 lut(vec3 c){ float n=lutSize; float b=c.b*(n-1.); float b0=floor(b); float b1=min(b0+1.,n-1.);
  vec2 q=vec2(c.r*(n-1.)+.5, c.g*(n-1.)+.5);
  return mix(texture2D(lutTex, vec2((b0*n+q.x)/(n*n), q.y/n)).rgb, texture2D(lutTex, vec2((b1*n+q.x)/(n*n), q.y/n)).rgb, b-b0); }
vec2 cbcr(vec3 c){ return vec2(-0.1687*c.r-0.3313*c.g+0.5*c.b, 0.5*c.r-0.4187*c.g-0.0813*c.b); }
void main(){
  vec4 s = texture2D(src, uv); vec3 c = s.rgb; float a = s.a;
  if (keyOn > 0.5) { float d = distance(cbcr(c), cbcr(keyCol)); a *= smoothstep(keySim, keySim + max(keyBlend, 0.001), d);
    vec2 cc = cbcr(c); if (keyCol.g > keyCol.r && keyCol.g > keyCol.b) c.g = min(c.g, max(c.r, c.b) + 0.5 * (c.g - max(c.r, c.b)) * step(0.0, -cc.x)); }
  c = c + bri;                                  // eq brightness(더하기)
  c = (c - 0.5) * con + 0.5;                    // eq contrast
  float y = dot(c, vec3(0.299, 0.587, 0.114)); c = mix(vec3(y), c, sat);
  // 색온도: ffmpeg colortemperature 4000K≈(1,.80,.65), 9000K≈(.82,.87,1) 실측에 맞춘 근사
  if (temp > 0.0) c *= mix(vec3(1.0), vec3(1.0, 0.80, 0.65), temp); else c *= mix(vec3(1.0), vec3(0.82, 0.87, 1.0), -temp);
  if (abs(hue) > 0.001) { float h = hue * 3.14159265; float Y = dot(c, vec3(0.299,0.587,0.114)); float I = dot(c, vec3(0.596,-0.274,-0.322)); float Q = dot(c, vec3(0.211,-0.523,0.312));
    float I2 = I*cos(h) - Q*sin(h), Q2 = I*sin(h) + Q*cos(h); c = vec3(Y+0.956*I2+0.621*Q2, Y-0.272*I2-0.647*Q2, Y-1.106*I2+1.703*Q2); }
  c = fade + c * (1.0 - fade);
  if (vig > 0.0) { float r = distance(uv, vec2(0.5)) / 0.7071; c *= 1.0 - vig * smoothstep(0.35, 1.0, r); }
  c = clamp(c, 0.0, 1.0);
  if (lutAmt > 0.0 && lutSize > 1.0) c = mix(c, lut(c), lutAmt);
  gl_FragColor = vec4(c * a, a);
}`;

export class GlFx {
  constructor() {
    this.canvas = document.createElement('canvas');
    const gl = this.gl = this.canvas.getContext('webgl', { premultipliedAlpha: true, preserveDrawingBuffer: true });
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(o)); return o; };
    const p = this.prog = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(p); gl.useProgram(p);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(p, 'p'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    this.tex = this.mk(0); this.lutTex = this.mk(1);
    gl.uniform1i(gl.getUniformLocation(p, 'src'), 0); gl.uniform1i(gl.getUniformLocation(p, 'lutTex'), 1);
    this.luts = {}; this.U = n => gl.getUniformLocation(p, n);
  }
  mk(unit) { const gl = this.gl, t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t; }
  /** strip = lutToStrip(...) 결과 */
  addLut(name, strip) { this.luts[name] = strip; }
  needs(item) { const a = item.adjust || {}; return !!(item.filter?.lut || item.chroma || Object.values(a).some(v => v)); }
  /** source(canvas/video/img)를 보정해 this.canvas에 그린다. 반환 canvas는 다음 호출 전에 바로 그려 써야 한다 */
  process(source, w, h, item) {
    const gl = this.gl, a = item.adjust || {};
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    gl.viewport(0, 0, w, h);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    const U = this.U;
    gl.uniform1f(U('bri'), (a.brightness || 0) * 0.25); gl.uniform1f(U('con'), 1 + (a.contrast || 0) * 0.5); gl.uniform1f(U('sat'), 1 + (a.saturation || 0));
    gl.uniform1f(U('temp'), a.temperature || 0); gl.uniform1f(U('hue'), a.hue || 0); gl.uniform1f(U('fade'), (a.fade || 0) * 0.25); gl.uniform1f(U('vig'), a.vignette || 0);
    const L = item.filter?.lut && this.luts[item.filter.lut];
    if (L) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.lutTex);
      if (this.curLut !== item.filter.lut) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, L.width, L.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, L.pixels); this.curLut = item.filter.lut; } }
    gl.uniform1f(U('lutAmt'), L ? (item.filter.amount ?? 1) : 0); gl.uniform1f(U('lutSize'), L ? L.size : 0);
    const k = item.chroma;
    gl.uniform1f(U('keyOn'), k ? 1 : 0);
    if (k) { const c = k.color; gl.uniform3f(U('keyCol'), parseInt(c.slice(1, 3), 16) / 255, parseInt(c.slice(3, 5), 16) / 255, parseInt(c.slice(5, 7), 16) / 255);
      gl.uniform1f(U('keySim'), (k.similarity ?? 0.3) * 0.5); gl.uniform1f(U('keyBlend'), (k.blend ?? 0.08) * 0.5); }
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    return this.canvas;
  }
}
