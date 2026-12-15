import * as THREE from "three";
import { seededRandom } from "./random.js";
import { carpetGeometry } from "./assets.js";
import { createSmoothGeometry } from './smoothGeometry.js';
import { Cloth } from "./cloth.js";
import { CARPET_HALF_THICKNESS } from './barGeometry.js';
import { DirtMap, createDirtNoise } from "./dirt.js";
import { createLayerOcclusion } from './occlusion.js';
import { createThicknessStrip } from './thickness.js';
import { createFringe } from './fringe.js';

// Offsets of the inner woven borders from straight lines, measured in
// top-down scan previews. Fade to zero at the edges to retain the outer trim.
// UV0 stays in physical cloth coordinates for hits, dirt, pile and the fold.
export function registerScan(geometry, map, id) {
  if (!['09', '07', '06'].includes(id)) return;
  const uv = geometry.attributes.uv.clone();
  for (let i = 0; i < uv.count; i++) {
    const x = uv.getX(i), y = 1 - uv.getY(i);
    const bow = 4 * x * (1 - x);
    const vertical = Math.min(1, 10*y, 10*(1-y));
    const horizontal = Math.min(1, 10*x, 10*(1-x));
    let dx = 0, dy = 0;
    if (id === '09') {
      // Kazak star, 480 x 543. Top bows down, lower border rises.
      dy = bow * (9 - 14*y) / 543;
      dx = (1 - 2*x) * (3 - 6*y) / 480;
    } else if (id === '07') {
      // Shirvan, 320 x 224. The right side dips near the top.
      dy = (2*x - 1) * (2 - 3*y) / 224;
      dx = (2*y - 1) * (2 - x) / 320;
    } else {
      // Yomut, 276 x 420. The lower border slopes towards the right.
      dy = (2*x - 1) * (3*y - 1) / 420;
      dx = -4*y / 276;
    }
    uv.setXY(i, x + horizontal*dx, 1 - y - vertical*dy);
  }
  geometry.setAttribute('uv1', uv);
  map.channel = 1;
}

export function createCarpet(seed, clothOptions = {}) {
  if (!clothOptions.map) throw new Error("A loaded rug scan is required");
  const grid = carpetGeometry(clothOptions, clothOptions.aspect);
  if (clothOptions.mobile) {
    grid.cols = Math.max(12, Math.round(grid.cols * .75 / 2) * 2);
    grid.rows = Math.max(12, Math.round(grid.rows * .75 / 2) * 2);
  }
  const cloth = new Cloth({seed,...clothOptions, ...grid});
  const dirt = new DirtMap({ dirtAmount: clothOptions.dirtAmount, foldAxis: cloth.foldAxis, width: cloth.width, height: cloth.height });
  const map = clothOptions.map;
  map.colorSpace = THREE.SRGBColorSpace;
  map.wrapS = map.wrapT = THREE.ClampToEdgeWrapping;
  map.repeat.set(1, 1);
  map.offset.set(0, 0);
  map.rotation = 0;
  const pile = document.createElement("canvas");
  pile.width = pile.height = 256;
  const ctx = pile.getContext("2d"),
    image = ctx.createImageData(256, 256);
  const random = seededRandom(`${seed}:normal`);
  for (let i = 0; i < image.data.length; i += 4) {
    const value = 100 + Math.floor(random() * 55);
    image.data[i] = image.data[i + 1] = image.data[i + 2] = value;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const bumpMap = new THREE.CanvasTexture(pile);
  bumpMap.wrapS = bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(8, 11);
  const material = new THREE.MeshPhysicalMaterial({
    name: 'carpet-wool',
    sheen: 0,
    sheenColor: '#c7b9a5',
    sheenRoughness: 1,
    specularIntensity: .08,
    map,
    bumpMap,
    bumpScale: clothOptions.pile ?? 0.006,
    roughness: 0.97,
    metalness: 0,
    side: THREE.DoubleSide,
    depthTest: true,
    depthWrite: true,
  });
  const dirtNoise = createDirtNoise();
  material.onBeforeCompile = (shader) => {
    shader.uniforms.dirtMap = { value: dirt.texture };
    // Fragment scans lack a complete border. Bind them more broadly than
    // intact museum rugs. Use physical UVs so the binding follows all hems.
    const fragment = ['03','04','05','06'].includes(clothOptions.scanId);
    shader.uniforms.woolBinding = { value: new THREE.Vector3(
      grid.width, grid.height, grid.span * (fragment ? .043 : .013)
    ) };
    shader.uniforms.dirtNoise = { value: dirtNoise };
    shader.uniforms.dirtyZone = { value: new THREE.Vector2(.5,.5) };
    material.userData.dirtyZone = shader.uniforms.dirtyZone;
    shader.uniforms.dirtyHint = { value: 0 };
    material.userData.dirtyHint = shader.uniforms.dirtyHint;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec2 vDirtUv;\nattribute vec2 clothOcclusion;\nvarying vec2 vClothOcclusion;")
      .replace("#include <uv_vertex>", "#include <uv_vertex>\nvDirtUv = uv;\nvClothOcclusion = clothOcclusion;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>\ntransformed += objectNormal * ${CARPET_HALF_THICKNESS};`);
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <common>",
      "#include <common>\nuniform vec3 woolBinding; uniform sampler2D dirtMap;\nuniform sampler2D dirtNoise;\nuniform vec2 dirtyZone;\nuniform float dirtyHint;\nvarying vec2 vDirtUv;\nvarying vec2 vClothOcclusion;",
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <map_fragment>",
      `#include <map_fragment>
      vec2 hem = min(vDirtUv, 1.0 - vDirtUv) * woolBinding.xy;
      float edge = min(hem.x, hem.y) / woolBinding.z;
      float aa = max(fwidth(edge), .001);
      if (edge < 1.0 + aa) {
        // Fit whole repeats between corner and midpoint, including the fold.
        float lengthAlong = hem.x > hem.y ? woolBinding.x : woolBinding.y;
        float repeats = floor(.5 * lengthAlong / woolBinding.z + .5);
        float along = max(hem.x, hem.y) * (2.0 * repeats / lengthAlong);
        float diamond = abs(fract(along) - .5) + abs(edge - .5);
        float line = min(abs(edge - .16), abs(edge - .86));
        float brass = 1.0 - smoothstep(.045, .045 + aa, min(line, abs(diamond - .22)));
        vec3 binding = mix(vec3(.095,.018,.018), vec3(.54,.31,.12), brass);
        diffuseColor.rgb = mix(binding, diffuseColor.rgb, smoothstep(1.0-aa, 1.0+aa, edge));
      }
      float dirt = texture2D(dirtMap, vDirtUv).r;
      float film = smoothstep(0.0, 1.0, dirt);
      float speckle = texture2D(dirtNoise, vDirtUv * vec2(19.0, 27.0)).r;
      float pileLuma = dot(diffuseColor.rgb, vec3(.2126, .7152, .0722));
      vec3 dustPile = mix(diffuseColor.rgb, pileLuma * vec3(1.04, 1.0, .92), film * .90);
      diffuseColor.rgb = dustPile * (1.0 - film * (.58 + (speckle - .5) * .08));
      float hintZone = 1.0 - smoothstep(.035, .18, distance(vDirtUv, dirtyZone));
      diffuseColor.rgb *= 1.0 - dirtyHint * hintZone * smoothstep(.1, .4, dirt) * .12;
    `,
    );
    shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `#include <aomap_fragment>
      float clothAO = gl_FrontFacing ? 1.0 : vClothOcclusion.x * vClothOcclusion.y;
      reflectedLight.indirectDiffuse *= clothAO;
      reflectedLight.indirectSpecular *= clothAO;
    `);
    shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
      vec3 woolIrradiance = (reflectedLight.directDiffuse + reflectedLight.indirectDiffuse) / max(diffuseColor.rgb, vec3(0.0001));
      float woolIlluminance = dot(woolIrradiance, vec3(.2126, .7152, .0722));
      vec3 woolBalanced = mix(vec3(woolIlluminance), woolIrradiance, .04);
      outgoingLight = diffuseColor.rgb * min(woolBalanced * 1.75, vec3(.96)) + (reflectedLight.directSpecular + reflectedLight.indirectSpecular) * .08;
      #include <opaque_fragment>
      gl_FragColor.a = 0.0;
    `);
  };
  // The compositor carries an opaque coverage mask in alpha (0 = wool).
  // Preserve physical diffuse light/shadow variation, with textile-specific
  // exposure and white balance. Additive specular must not bleach dark dyes.
  material.customProgramCacheKey = () => "coverhit-carpet-bound-v6";
  const mesh = new THREE.Mesh(cloth.geometry, material);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.name = "carpet";
  const updateAO=createLayerOcclusion(cloth), strip=createThicknessStrip(cloth);
  mesh.add(strip.mesh);
  const fringe=createFringe(cloth,{seed,type:clothOptions.id,map});
  if(fringe.mesh)mesh.add(fringe.mesh);
  cloth.fringe=fringe;
  cloth.updateShading=()=>{updateAO();strip.update();fringe.update();};
  cloth.updateShading();
  const smooth=createSmoothGeometry(cloth);
  mesh.geometry=smooth.geometry;
  registerScan(mesh.geometry, map, clothOptions.scanId);
  cloth.updateRenderGeometry=smooth.update;
  cloth.renderGeometry=smooth.geometry;
  // Match the displaced visible surface in the shadow pass; otherwise the
  // 6 mm mismatch detaches the pipe contact and causes cloth self-shadow acne.
  const depthMaterial=new THREE.MeshDepthMaterial({depthPacking:THREE.RGBADepthPacking,side:THREE.DoubleSide});
  depthMaterial.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader.replace('#include <begin_vertex>',`#include <begin_vertex>\ntransformed += normalize(normal) * ${CARPET_HALF_THICKNESS};`);
  };
  depthMaterial.customProgramCacheKey=()=> 'coverhit-cloth-depth-thickness-v1';
  mesh.customDepthMaterial=depthMaterial;
  return {
    mesh,
    cloth,
    dirt,
    fringe,
    dispose() {
      cloth.dispose();
      material.dispose();
      depthMaterial.dispose();
      strip.dispose();
      fringe.dispose();

      bumpMap.dispose();
      dirt.texture.dispose();
      dirtNoise.dispose();
    },
  };
}
