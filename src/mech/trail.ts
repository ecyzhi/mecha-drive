import * as THREE from 'three';

/** A camera-facing ribbon that follows a moving point (wingtip contrails). */
export class Trail {
  readonly mesh: THREE.Mesh;
  private points: THREE.Vector3[] = [];
  private readonly positions: Float32Array;
  private readonly alphas: Float32Array;
  private readonly geo: THREE.BufferGeometry;
  private readonly mat: THREE.ShaderMaterial;
  private readonly tmpA = new THREE.Vector3();
  private readonly tmpB = new THREE.Vector3();
  private readonly tmpC = new THREE.Vector3();

  constructor(
    private readonly length = 48,
    private width = 0.9,
    color = new THREE.Color('#ff4a3d'),
  ) {
    this.positions = new Float32Array(length * 2 * 3);
    this.alphas = new Float32Array(length * 2);
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < length - 1; i++) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: color }, uStrength: { value: 1 } },
      vertexShader: `attribute float aAlpha; varying float vA; void main(){ float d = distance(position, cameraPosition); vA = aAlpha * smoothstep(16.0, 70.0, d); gl_Position = projectionMatrix * viewMatrix * vec4(position,1.0); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uStrength; varying float vA; void main(){ gl_FragColor = vec4(uColor * 1.6, vA * uStrength); }`,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(this.geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
  }

  setColor(c: THREE.Color) {
    this.mat.uniforms.uColor.value.copy(c);
  }

  setStrength(s: number) {
    this.mat.uniforms.uStrength.value = s;
  }

  reset(p: THREE.Vector3) {
    this.points = Array.from({ length: this.length }, () => p.clone());
  }

  update(head: THREE.Vector3, camPos: THREE.Vector3) {
    if (this.points.length === 0) this.reset(head);
    const last = this.points.pop()!;
    last.copy(head);
    this.points.unshift(last);
    const n = this.points.length;
    for (let i = 0; i < n; i++) {
      const p = this.points[i];
      const next = this.points[Math.min(n - 1, i + 1)];
      const prev = this.points[Math.max(0, i - 1)];
      const dir = this.tmpA.subVectors(prev, next);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      const toCam = this.tmpB.subVectors(camPos, p);
      const side = this.tmpC.crossVectors(dir, toCam).normalize();
      const t = i / (n - 1);
      const w = this.width * (1 - t * 0.7);
      this.positions[i * 6 + 0] = p.x + side.x * w;
      this.positions[i * 6 + 1] = p.y + side.y * w;
      this.positions[i * 6 + 2] = p.z + side.z * w;
      this.positions[i * 6 + 3] = p.x - side.x * w;
      this.positions[i * 6 + 4] = p.y - side.y * w;
      this.positions[i * 6 + 5] = p.z - side.z * w;
      const a = Math.pow(1 - t, 1.6) * 0.75;
      this.alphas[i * 2] = a;
      this.alphas[i * 2 + 1] = a;
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.aAlpha.needsUpdate = true;
  }
}
