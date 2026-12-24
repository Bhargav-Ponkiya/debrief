/** A small WebGL sphere for the voice orb. Plain WebGL, because one shader doesn't need a 3D library. */
const VERTEX = 'attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}';

const FRAGMENT = `
precision highp float;
uniform vec2 size;
uniform float phase, level, speak, think, cut, dark;

float hash(vec3 p){p=fract(p*.3183099+.1);p*=17.;return fract(p.x*p.y*p.z*(p.x+p.y+p.z));}
float noise(vec3 x){
  vec3 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);
  return mix(mix(mix(hash(i),hash(i+vec3(1,0,0)),f.x),mix(hash(i+vec3(0,1,0)),hash(i+vec3(1,1,0)),f.x),f.y),
             mix(mix(hash(i+vec3(0,0,1)),hash(i+vec3(1,0,1)),f.x),mix(hash(i+vec3(0,1,1)),hash(i+vec3(1,1,1)),f.x),f.y),f.z);
}
float fbm(vec3 p){float v=0.,a=.5;for(int i=0;i<2;i++){v+=a*noise(p);p=p*1.9+7.1;a*=.42;}return v/.71;}

void main(){
  vec2 p=(gl_FragCoord.xy-.5*size)/(.5*min(size.x,size.y))*1.5;
  float d=length(p);
  vec2 dir=p/max(d,.001);
  // Tilted and off-centre, so the noise grid doesn't show up as a square outline.
  vec2 e=mat2(.82,.57,-.57,.82)*dir*1.15+vec2(3.37,1.71);
  float edge=noise(vec3(e.x+.4*e.y,e.y,phase*.55+.35*e.x));
  float R=.93+level*.1+(edge-.5)*(.03+level*.22+think*.05)-cut*.13;
  float px=3./min(size.x,size.y);
  float inside=smoothstep(R+px,R-px,d);

  vec3 lime=vec3(.784,.945,.412), coral=vec3(.93,.33,.34);
  vec3 deep=mix(vec3(.80,.79,.74),vec3(.10,.11,.14),dark);
  vec3 soft=mix(vec3(.985,.98,.96),vec3(.25,.27,.33),dark);

  float z=sqrt(max(R*R-d*d,0.));
  vec3 n=vec3(p,z)/R;
  float turn=phase*(.12+think*.5);
  float s=sin(turn),c=cos(turn);
  vec3 q=vec3(c*n.x+s*n.z,n.y,c*n.z-s*n.x)*.95;
  vec3 warp=vec3(fbm(q+phase*.18),fbm(q+4.2-phase*.14),fbm(q+9.7));
  float flow=fbm(q+warp*1.5);
  vec3 col=mix(deep,soft,smoothstep(.25,.75,flow+.28*n.y));
  float vein=smoothstep(.42,.85,fbm(q*1.1+warp*1.8+3.));
  float wash=speak*smoothstep(-.1,.6,flow+.3*level+.15*n.y);
  col=mix(col,lime,clamp(vein*(.45+level*.9+think*.35)+wash,0.,1.));
  col=mix(col,vec3(.36,.62,.22),speak*.6*smoothstep(.62,.18,flow+.16*n.y));
  col=mix(col,vec3(.95,1.,.78),speak*.5*smoothstep(.6,.95,flow+.2*n.y));
  col=mix(col,coral,cut*.85);

  float fres=pow(1.-z/R,2.4);
  col=mix(col,mix(vec3(.42,.42,.38),vec3(.66,.72,.62),dark),fres*mix(.45,.5,dark)*(1.-.5*speak));
  col+=pow(max(dot(n,normalize(vec3(-.45,.62,.7))),0.),28.)*mix(.35,.3,dark);
  col*=.9+.14*n.y;

  vec3 halo=mix(lime,coral,cut);
  float glow=exp(-max(d-R,0.)*5.5)*(speak*(.28+level*.6)+cut*.35)*smoothstep(1.5,1.12,d);
  float a=max(inside,glow*(1.-inside));
  gl_FragColor=vec4(mix(halo*glow,col,inside),a);
}`;

export interface OrbLook {
  /** Loudness, 0 to 1. */
  level: number;
  speak: number;
  think: number;
  /** 1 at the moment the caller cuts in, then fading. */
  cut: number;
}

export interface OrbRenderer {
  draw: (look: OrbLook, phase: number, dark: boolean) => void;
  resize: (scale: number) => void;
  dispose: () => void;
}

/** Null where WebGL isn't available; the caller then shows a plain CSS sphere. */
export function createOrb(canvas: HTMLCanvasElement): OrbRenderer | null {
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' });
  if (!gl) return null;
  const program = gl.createProgram();
  for (const [type, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'a');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const at = Object.fromEntries(['size', 'phase', 'level', 'speak', 'think', 'cut', 'dark'].map((n) => [n, gl.getUniformLocation(program, n)]));

  return {
    resize(scale) {
      const side = Math.max(1, Math.round(canvas.clientWidth * scale));
      if (canvas.width !== side) canvas.width = canvas.height = side;
      gl.viewport(0, 0, side, side);
    },
    draw(look, phase, dark) {
      gl.uniform2f(at.size, canvas.width, canvas.height);
      gl.uniform1f(at.phase, phase);
      gl.uniform1f(at.level, look.level);
      gl.uniform1f(at.speak, look.speak);
      gl.uniform1f(at.think, look.think);
      gl.uniform1f(at.cut, look.cut);
      gl.uniform1f(at.dark, dark ? 1 : 0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    dispose() {
      gl.deleteProgram(program);
    },
  };
}
