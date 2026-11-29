import {
  Camera, ConstantAlphaFactor, CustomBlending, FramebufferTexture, Mesh,
  OneMinusConstantAlphaFactor, PlaneGeometry, ShaderMaterial, type WebGLRenderer,
} from 'three';

// Mix the finished views, including their alpha. Overlapping translucent meshes
// would expose internal faces and change the appearance of ghosted layers.
export function createModelCrossfade(renderer: WebGLRenderer) {
  let frame: FramebufferTexture | undefined;
  const material = new ShaderMaterial({
    uniforms: {outgoing: {value: null}},
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: 'uniform sampler2D outgoing; void main() { gl_FragColor = texelFetch(outgoing, ivec2(gl_FragCoord.xy), 0); }',
    depthTest: false, depthWrite: false, blending: CustomBlending,
    blendSrc: OneMinusConstantAlphaFactor, blendDst: ConstantAlphaFactor,
  });
  const quad = new Mesh(new PlaneGeometry(2, 2), material);
  quad.frustumCulled = false;
  const camera = new Camera();
  return {
    capture() {
      const {width, height} = renderer.domElement;
      if (!frame || frame.image.width !== width || frame.image.height !== height) {
        frame?.dispose();
        frame = new FramebufferTexture(width, height);
        material.uniforms.outgoing.value = frame;
      }
      renderer.copyFramebufferToTexture(frame);
    },
    blend(mix: number) {
      material.blendAlpha = mix;
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      try { renderer.render(quad, camera); }
      finally { renderer.autoClear = autoClear; }
    },
    dispose() {
      frame?.dispose();
      quad.geometry.dispose();
      material.dispose();
    },
  };
}
