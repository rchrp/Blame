"use client";

import { useEffect, useRef, type RefObject } from "react";

// A glass sphere drawn live in WebGL, lit by the light that runs around a
// story's card in Blame while its agent works (the app's "story-progress"
// border effect, packages/app/src/hooks): the same ramp, turning around the
// sphere's rim, its glow spilling out around it and into the glass. The
// statement's orb has the app's own blue to sky; the epics' have colours of
// their own. A light (0 to 1, set by the page's scroll) can turn it on from
// dark glass; once on, the light keeps turning and the glow breathes like a
// card in review. With reduced motion it is drawn once, still.

export type OrbLight = { on: number };

// The ramp's head and tail colours, in sRGB. An orb takes one by its name,
// which a server component can pass.
type OrbPalette = { head: [number, number, number]; tail: [number, number, number] };

const palettes = {
  // The app's colours for a running story: oklch(0.65 0.22 255) and
  // oklch(0.85 0.12 235).
  progress: { head: [0, 0.545, 1], tail: [0.47, 0.855, 1] },
  violet: { head: [0.56, 0.4, 1], tail: [0.94, 0.67, 0.99] },
  emerald: { head: [0.03, 0.72, 0.5], tail: [0.6, 0.97, 0.82] },
  amber: { head: [0.98, 0.45, 0.09], tail: [1, 0.86, 0.5] },
} satisfies Record<string, OrbPalette>;

export type OrbPaletteName = keyof typeof palettes;

const LIT: RefObject<OrbLight> = { current: { on: 1 } };

// The sphere's diameter, as a part of the canvas's width: the rest is room
// for its glow to fade out.
export const ORB_SHARE = 0.625;
// One breath of the glow, in seconds.
const BREATH = 4.2;

const vertexSource = `
  attribute vec2 position;
  void main() { gl_Position = vec4(position, 0.0, 1.0); }
`;

const fragmentSource = `
  precision highp float;

  uniform vec2 size;
  uniform float radius;
  uniform float pixel;
  uniform float phase;
  uniform float on;
  uniform float breath;

  // The ramp's colours: its head (the app's blue) and its tail (its sky,
  // at 75%).
  uniform vec3 head;
  uniform vec3 tail;
  #define BLUE head
  #define SKY vec4(tail, 0.75)
  const float PI2 = 6.28318530718;

  // The app's ramp (progressRamp): nothing, then the tail rising, tail to
  // head, and the head fading.
  vec4 ramp(float v) {
    if (v < 0.68056) return vec4(BLUE, 0.0);
    if (v < 0.79167) return mix(vec4(SKY.rgb, 0.0), SKY, (v - 0.68056) / 0.11111);
    if (v < 0.90278) return mix(SKY, vec4(BLUE, 1.0), (v - 0.79167) / 0.11111);
    return vec4(BLUE, mix(1.0, 0.0, (v - 0.90278) / 0.09722));
  }

  float bearing(vec2 p) {
    return fract(atan(p.x, p.y) / PI2 - phase + 1.0);
  }

  // The arc's light, scattered into the glass: summed from points along
  // the rim, near and wide, and seen again, fainter, across the sphere.
  vec3 scatter(vec3 n) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < 24; i++) {
      float t = (float(i) + 0.5) / 24.0;
      vec4 c = ramp(fract(t - phase + 1.0));
      vec3 q = vec3(sin(t * PI2), cos(t * PI2), 0.0);
      float toward = dot(n - q, n - q);
      float across = dot(n + q, n + q);
      sum += c.rgb * c.a * (exp(-toward * 9.0) * 0.8 + exp(-toward * 2.4) * 0.22 + exp(-across * 14.0) * 0.18);
    }
    return sum * 0.5;
  }

  void main() {
    vec2 point = gl_FragCoord.xy - size * 0.5;
    vec2 p = point / radius;
    float r = length(p);
    float lit = smoothstep(0.0, 1.0, on);
    float arcOn = smoothstep(0.0, 0.55, on);
    float glassOn = smoothstep(0.2, 1.0, on);
    float glowOn = smoothstep(0.35, 1.0, on) * breath;

    vec4 arc = ramp(bearing(p));
    vec3 color = vec3(0.0);
    float alpha = 0.0;

    // The glass, inside the rim.
    float cover = 1.0 - smoothstep(1.0 - pixel / radius, 1.0 + pixel / radius, r);
    if (cover > 0.0) {
      float z = sqrt(max(0.0, 1.0 - r * r));
      vec3 n = vec3(p, z);
      float edge = 1.0 - z;

      // Off: dark glass, a faint rim and the window it reflects.
      vec3 glass = vec3(0.008, 0.009, 0.014);
      glass += vec3(0.11, 0.12, 0.15) * pow(edge, 3.0) * 0.55;
      vec3 window = normalize(vec3(-0.75, 0.9, 0.45));
      float facing = max(dot(n, normalize(window + vec3(0.0, 0.0, 1.0))), 0.0);
      float spot = pow(facing, 700.0) + pow(facing, 70.0) * 0.07;
      float sheen = smoothstep(0.8, 0.99, dot(n, window)) * 0.03;
      glass += vec3(0.88, 0.93, 1.0) * (spot * (0.45 + 0.4 * lit) + sheen);

      // On: a deep blue body, darkest in its middle, lit from its rim
      // where the light runs, its edge catching the sky.
      vec3 body = vec3(0.004, 0.006, 0.012) + BLUE * 0.03;
      body += BLUE * (0.2 * pow(edge, 2.2) + 0.06 * smoothstep(0.1, -1.0, n.y));
      body += SKY.rgb * pow(edge, 6.0) * 0.16;
      vec3 light = scatter(n);

      color = glass + body * glassOn + light * mix(arcOn * 0.55, 1.0, glassOn);
      alpha = cover;
    }

    // The light on the rim, and its glow around the sphere, as the app
    // draws it around a card: a stroke, a near and a far glow.
    float d = (r - 1.0) * radius;
    float outside = max(d, 0.0);
    float stroke = 1.0 - smoothstep(1.2 * pixel, 2.6 * pixel, abs(d));
    float near = exp(-(outside * outside) / (2.0 * pow(9.0 * pixel, 2.0))) * 0.42;
    float far = exp(-(outside * outside) / (2.0 * pow(radius * 0.11, 2.0))) * 0.22;
    // Inside, the glass carries the light (scatter): the glows stay out.
    float beyond = smoothstep(-2.0 * pixel, 0.0, d);
    vec3 ring = arc.rgb * arc.a * (stroke + (near + far) * beyond) * arcOn;
    // The whole sphere's halo, breathing.
    vec3 halo = BLUE * exp(-pow(outside / (radius * 0.3), 2.0)) * 0.16 * glowOn;
    halo += SKY.rgb * exp(-pow(outside / (radius * 0.06), 2.0)) * 0.08 * glowOn;
    halo *= beyond;

    color += (ring + halo) * (1.0 - cover * 0.35);
    // Soft highlights rather than clipped ones.
    color = 1.0 - exp(-color * 1.35);
    alpha = max(alpha, max(color.r, max(color.g, color.b)));
    gl_FragColor = vec4(color, alpha);
  }
`;

export function Orb({
  light = LIT,
  palette = "progress",
  turn = 6,
  start = 0.62,
  maxRatio = 2,
  className,
}: {
  light?: RefObject<OrbLight>;
  palette?: OrbPaletteName;
  // One turn of the light, in seconds, and where it starts (0 to 1, from
  // the top, clockwise).
  turn?: number;
  start?: number;
  // The most device pixels per CSS pixel it draws.
  maxRatio?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const gl = canvas?.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true });
    if (!canvas || !gl) return;
    const program = createProgram(gl);
    if (!program) return;
    gl.useProgram(program);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    const uniform = (name: string) => gl.getUniformLocation(program, name);
    const at = {
      size: uniform("size"),
      radius: uniform("radius"),
      pixel: uniform("pixel"),
      phase: uniform("phase"),
      on: uniform("on"),
      breath: uniform("breath"),
    };
    gl.uniform3fv(uniform("head"), palettes[palette].head);
    gl.uniform3fv(uniform("tail"), palettes[palette].tail);

    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const began = performance.now();
    const draw = (time: number) => {
      const seconds = still ? 0 : (time - began) / 1000;
      // The light sweeps in as it comes on, then keeps turning.
      const { on } = light.current;
      gl.uniform1f(at.phase, (start + seconds / turn + on * 0.4) % 1);
      gl.uniform1f(at.on, on);
      gl.uniform1f(at.breath, 0.86 + 0.14 * Math.sin((seconds / BREATH) * Math.PI * 2));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const resize = () => {
      const ratio = Math.min(window.devicePixelRatio || 1, maxRatio);
      const width = Math.max(1, Math.round(canvas.clientWidth * ratio));
      const height = Math.max(1, Math.round(canvas.clientHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
      gl.uniform2f(at.size, width, height);
      gl.uniform1f(at.radius, (width * ORB_SHARE) / 2);
      gl.uniform1f(at.pixel, ratio);
      draw(performance.now());
    };

    // Drawn only while on screen; still, drawn once each time it shows.
    let frame = 0;
    let visible = false;
    const loop = (time: number) => {
      draw(time);
      frame = visible ? window.requestAnimationFrame(loop) : 0;
    };
    const watch = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (!visible) return;
      if (still) draw(performance.now());
      else if (!frame) frame = window.requestAnimationFrame(loop);
    });
    const sizes = new ResizeObserver(resize);
    sizes.observe(canvas);
    watch.observe(canvas);
    resize();

    return () => {
      visible = false;
      window.cancelAnimationFrame(frame);
      watch.disconnect();
      sizes.disconnect();
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [light, palette, turn, start, maxRatio]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}

function createProgram(gl: WebGLRenderingContext) {
  const compile = (type: number, source: string) => {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
    console.error(gl.getShaderInfoLog(shader));
    gl.deleteShader(shader);
    return null;
  };
  const vertex = compile(gl.VERTEX_SHADER, vertexSource);
  const fragment = compile(gl.FRAGMENT_SHADER, fragmentSource);
  if (!vertex || !fragment) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : null;
}
