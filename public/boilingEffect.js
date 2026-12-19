/* =====================================================================
   boilingEffect.js — 一品香 3D 火鍋「滾湯特效」
   需要：three.js r128（全域 THREE）。不用外部貼圖或其他套件。

   用法：
     const fx = createBoilingEffect(model, { 可選參數 });
     // 每一幀：
     fx.update(deltaTimeSeconds, intensity0to1);
     // 關閉／移除：
     fx.setEnabled(false);  fx.dispose();

   model = GLTFLoader 載入後的 gltf.scene（模型本地座標，單位公尺，Y 朝上）。
   所有特效都加在 model 底下，模型縮放、旋轉、移動時會跟著走。
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- 可調整的參數（也可在 createBoilingEffect 第二個參數覆寫） ---------- */
  var DEFAULTS = {
    // 湯面位置（模型本地座標）
    center: [0, 0.001],      // 湯面圓心 x, z
    radius: 0.0555,          // 湯面半徑
    surfaceY: 0.0507,        // 波紋平面高度（略高於 broth 網格最高點 0.0503）

    // 1. 湯面波紋
    brothColor: '#b4521a',   // 湯面顏色（暖琥珀）
    brothOpacity: 0.6,       // 湯面不透明度
    waveScale: 3.2,          // 波紋細密度（越大越細碎）
    waveSpeed: 0.35,         // 波紋流動速度
    highlight: 1.1,         // 高光強度
    fresnel: 0.45,           // 邊緣反光強度

    // 2. 氣泡與漣漪
    bubbleCount: 70,         // 氣泡數量（手機自動 × mobileFactor）
    bubbleMinSize: 0.0018,    // 氣泡最小直徑
    bubbleMaxSize: 0.0055,    // 氣泡最大直徑
    bubbleLife: [0.35, 1.0],  // 單顆氣泡從冒出到破掉的秒數範圍
    burstiness: 0.75,        // 一陣一陣的程度（0 = 平均，1 = 非常集中）
    rippleCount: 40,         // 同時存在的漣漪上限
    rippleLife: 0.55,        // 漣漪擴散到消失的秒數
    rippleGrow: 3.2,         // 漣漪最後放大到氣泡大小的幾倍

    // 3. 蒸氣
    steamCount: 42,          // 蒸氣粒子數量（手機自動 × mobileFactor）
    steamOpacity: 0.24,      // 蒸氣最大不透明度
    steamHeight: 0.15,       // 蒸氣飄到湯面上方多高後完全消失（食材最高約高出湯面 0.057）
    steamSize: [0.04, 0.13], // 蒸氣粒子起始 / 結束大小
    steamLife: [2.8, 4.6],   // 單顆蒸氣存在秒數範圍
    steamDrift: 0.016,
    steamStart: 0.015,       // 蒸氣從湯面上方多高開始出現（避開被食材擋住）       // 左右飄移幅度

    bubbleEdgeBias: 0.6,     // 氣泡偏向鍋邊的比例（食材中間擋住看不到，鍋邊最明顯）

    // 4. 食材隨湯微微浮動（只移動節點位置，不動材質）
    foodNodes: ['cabbage_crab','prawns','abalone','scallop_shell','scallop','shiitake','shiitake_tomato','tomato','crab_claw','crab_leg','tomato_bit'],
    foodBob: 0.0009,         // 上下浮動幅度（公尺）
    foodTilt: 0.03,          // 搖晃角度（弧度）
    foodSpeed: 2.2,          // 浮動速度

    // 效能
    mobileFactor: 0.5,       // 手機上粒子數量倍率
    maxDelta: 0.1            // 單幀最大時間差（避免切回分頁時暴衝）
  };

  var isMobile = function () {
    try { return matchMedia('(pointer:coarse)').matches || innerWidth < 700; } catch (e) { return false; }
  };
  var reducedMotion = function () {
    try { return matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  };
  var rand = function (a, b) { return a + Math.random() * (b - a); };

  /* ---------- 共用 GLSL：2D simplex noise + fbm ---------- */
  var NOISE = [
    'vec3 _p3(vec3 x){return mod(((x*34.0)+1.0)*x,289.0);}',
    'float snoise(vec2 v){',
    ' const vec4 C=vec4(0.211324865405187,0.366025403784439,-0.577350269189626,0.024390243902439);',
    ' vec2 i=floor(v+dot(v,C.yy));vec2 x0=v-i+dot(i,C.xx);',
    ' vec2 i1=(x0.x>x0.y)?vec2(1.0,0.0):vec2(0.0,1.0);',
    ' vec4 x12=x0.xyxy+C.xxzz;x12.xy-=i1;i=mod(i,289.0);',
    ' vec3 p=_p3(_p3(i.y+vec3(0.0,i1.y,1.0))+i.x+vec3(0.0,i1.x,1.0));',
    ' vec3 m=max(0.5-vec3(dot(x0,x0),dot(x12.xy,x12.xy),dot(x12.zw,x12.zw)),0.0);m=m*m;m=m*m;',
    ' vec3 x=2.0*fract(p*C.www)-1.0;vec3 h=abs(x)-0.5;vec3 ox=floor(x+0.5);vec3 a0=x-ox;',
    ' m*=1.79284291400159-0.85373472095314*(a0*a0+h*h);',
    ' vec3 g;g.x=a0.x*x0.x+h.x*x0.y;g.yz=a0.yz*x12.xz+h.yz*x12.yw;return 130.0*dot(m,g);}',
    'float fbm(vec2 p,float t){float v=0.0;float a=0.5;',
    ' for(int i=0;i<4;i++){v+=a*snoise(p+vec2(t*0.6,-t*0.45));p=p*2.03+vec2(1.7,9.2);a*=0.5;t*=1.35;}',
    ' return v;}'
  ].join('\n');

  /* ---------- 1. 湯面波紋 ---------- */
  function makeSurface(P) {
    var geo = new THREE.CircleGeometry(P.radius, 96);
    geo.rotateX(-Math.PI / 2);
    var mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: {
        uTime: { value: 0 }, uIntensity: { value: 1 },
        uColor: { value: new THREE.Color(P.brothColor) },
        uOpacity: { value: P.brothOpacity }, uScale: { value: P.waveScale },
        uHigh: { value: P.highlight }, uFres: { value: P.fresnel },
        uRadius: { value: P.radius }
      },
      vertexShader: [
        'varying vec2 vUv;varying vec3 vWorld;varying vec3 vUp;varying vec3 vTx;varying vec3 vTz;',
        'uniform float uRadius;',
        'void main(){vUv=position.xz/uRadius;',
        ' vec4 w=modelMatrix*vec4(position,1.0);vWorld=w.xyz;',
        ' vUp=normalize((modelMatrix*vec4(0.0,1.0,0.0,0.0)).xyz);',
        ' vTx=normalize((modelMatrix*vec4(1.0,0.0,0.0,0.0)).xyz);',
        ' vTz=normalize((modelMatrix*vec4(0.0,0.0,1.0,0.0)).xyz);',
        ' gl_Position=projectionMatrix*viewMatrix*w;}'
      ].join('\n'),
      fragmentShader: [
        'uniform float uTime,uIntensity,uOpacity,uScale,uHigh,uFres;uniform vec3 uColor;',
        'varying vec2 vUv;varying vec3 vWorld;varying vec3 vUp;varying vec3 vTx;varying vec3 vTz;',
        NOISE,
        'void main(){',
        ' float r=length(vUv);if(r>1.0)discard;',
        ' vec2 p=vUv*uScale;float t=uTime;',
        ' float n=fbm(p,t);float e=0.04;',
        ' float dx=fbm(p+vec2(e,0.0),t)-n;float dz=fbm(p+vec2(0.0,e),t)-n;',
        ' float amp=(0.55+0.9*uIntensity);',
        ' vec3 N=normalize(vUp-(vTx*dx+vTz*dz)*amp*9.0);',
        ' vec3 V=normalize(cameraPosition-vWorld);',
        ' vec3 L=normalize(vUp*1.2+vTx*-0.4+vTz*0.6);',
        ' float spec=pow(max(dot(reflect(-L,N),V),0.0),48.0);',
        ' float spec2=pow(max(dot(reflect(-normalize(vUp+vTx*0.7),N),V),0.0),90.0);',
        ' float fres=pow(1.0-max(dot(N,V),0.0),3.0);',
        ' vec3 col=uColor*(0.78+0.45*n)+vec3(1.0,0.86,0.62)*(spec*uHigh+spec2*uHigh*0.6)+vec3(1.0,0.8,0.55)*fres*uFres;',
        ' float edge=smoothstep(1.0,0.82,r);',
        ' float a=uOpacity*(0.75+0.35*n)*edge+spec*0.35*edge;',
        ' gl_FragColor=vec4(col,clamp(a,0.0,0.95));}'
      ].join('\n')
    });
    var m = new THREE.Mesh(geo, mat);
    m.position.set(P.center[0], P.surfaceY, P.center[1]);
    m.renderOrder = 2;
    m.name = 'boil_surface';
    return m;
  }

  /* ---------- 2. 氣泡（InstancedMesh） ---------- */
  function makeBubbleMaterial() {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      vertexShader: [
        'varying vec3 vN;varying vec3 vV;',
        'void main(){',
        ' vec4 mv=modelViewMatrix*instanceMatrix*vec4(position,1.0);',
        ' vN=normalize(normalMatrix*mat3(instanceMatrix)*normal);vV=normalize(-mv.xyz);',
        ' gl_Position=projectionMatrix*mv;}'
      ].join('\n'),
      fragmentShader: [
        'varying vec3 vN;varying vec3 vV;',
        'void main(){',
        ' vec3 N=normalize(vN);float f=pow(1.0-max(dot(N,vV),0.0),2.2);',
        ' vec3 L=normalize(vec3(-0.4,0.8,0.5));',
        ' float s=pow(max(dot(reflect(-L,N),vV),0.0),60.0);',
        ' vec3 col=mix(vec3(1.0,0.78,0.5),vec3(1.0,0.95,0.85),f)+s;',
        ' gl_FragColor=vec4(col,clamp(0.08+0.62*f+s,0.0,0.95));}'
      ].join('\n')
    });
  }
  function makeRingMaterial() {
    return new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: [
        'varying float vA;varying float vR;',
        'void main(){vA=instanceColor.r;vR=length(position.xz);',
        ' gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.0);}'
      ].join('\n'),
      fragmentShader: [
        'varying float vA;varying float vR;',
        'void main(){float k=smoothstep(0.86,0.93,vR)*smoothstep(1.0,0.93,vR);',
        ' gl_FragColor=vec4(vec3(1.0,0.85,0.62),vA*k*0.95);}'
      ].join('\n')
    });
  }

  /* ---------- 3. 蒸氣（Points + 程式產生的柔邊貼圖） ---------- */
  function makeSoftTexture() {
    var c = document.createElement('canvas'); c.width = c.height = 64;
    var g = c.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.4, 'rgba(255,255,255,.45)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
    var t = new THREE.CanvasTexture(c); t.needsUpdate = true;
    return t;
  }
  function makeSteam(P, n) {
    var geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(new Float32Array(n), 1));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(new Float32Array(n), 1));
    var tex = makeSoftTexture();
    var mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false,
      uniforms: { uMap: { value: tex }, uPx: { value: 800 }, uScale: { value: 1 } },
      vertexShader: [
        'attribute float aSize;attribute float aAlpha;varying float vA;uniform float uPx;uniform float uScale;',
        'void main(){vA=aAlpha;vec4 mv=modelViewMatrix*vec4(position,1.0);',
        ' gl_PointSize=aSize*uScale*uPx*projectionMatrix[1][1]*0.5/max(-mv.z,0.0001);',
        ' gl_Position=projectionMatrix*mv;}'
      ].join('\n'),
      fragmentShader: [
        'uniform sampler2D uMap;varying float vA;',
        'void main(){float a=texture2D(uMap,gl_PointCoord).a*vA;if(a<0.003)discard;',
        ' gl_FragColor=vec4(vec3(1.0,0.98,0.95),a);}'
      ].join('\n')
    });
    var pts = new THREE.Points(geo, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 4;
    pts.name = 'boil_steam';
    var size = new THREE.Vector2();
    pts.onBeforeRender = function (renderer) {
      renderer.getDrawingBufferSize(size);
      mat.uniforms.uPx.value = size.y;
      mat.uniforms.uScale.value = pts.matrixWorld.getMaxScaleOnAxis();
    };
    return pts;
  }

  /* ---------- 主函式 ---------- */
  window.createBoilingEffect = function (model, options) {
    var P = {}, k;
    for (k in DEFAULTS) P[k] = DEFAULTS[k];
    for (k in (options || {})) P[k] = options[k];
    var mob = isMobile(), calm = reducedMotion();
    var f = mob ? P.mobileFactor : 1;
    var nB = calm ? 0 : Math.max(4, Math.round(P.bubbleCount * f));
    var nR = calm ? 0 : Math.max(4, Math.round(P.rippleCount * f));
    var nS = Math.max(6, Math.round(P.steamCount * f * (calm ? 0.4 : 1)));

    var root = new THREE.Group(); root.name = 'boilingEffect';
    model.add(root);

    var surface = makeSurface(P); root.add(surface);

    var dummy = new THREE.Object3D();
    var bubbles = null, rings = null, bState = [], rState = [];
    if (nB) {
      bubbles = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 14, 10), makeBubbleMaterial(), nB);
      bubbles.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      bubbles.renderOrder = 3; bubbles.frustumCulled = false; bubbles.name = 'boil_bubbles';
      root.add(bubbles);
      for (var i = 0; i < nB; i++) bState.push({ t: 0, life: 0, wait: rand(0, 1.5), x: 0, z: 0, s: 0 });
      var rg = new THREE.RingGeometry(0.86, 1, 40); rg.rotateX(-Math.PI / 2);
      rings = new THREE.InstancedMesh(rg, makeRingMaterial(), nR);
      rings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      rings.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(nR * 3), 3);
      rings.instanceColor.setUsage(THREE.DynamicDrawUsage);
      rings.renderOrder = 3; rings.frustumCulled = false; rings.name = 'boil_ripples';
      root.add(rings);
      for (var j = 0; j < nR; j++) rState.push({ t: 1, x: 0, z: 0, s: 0 });
    }

    var steam = makeSteam(P, nS), sState = [];
    root.add(steam);
    for (var q = 0; q < nS; q++) sState.push({ t: 1, life: 1, wait: rand(0, 3), x: 0, z: 0, ph: Math.random() * 6.28 });

    var time = 0, enabled = true, ringNext = 0;
    var randInDisc = function (s) {
      var a = Math.random() * 6.2832, d = Math.sqrt(Math.random()) * P.radius * 0.88;
      s.x = P.center[0] + Math.cos(a) * d; s.z = P.center[1] + Math.sin(a) * d;
    };
    var randBubble = function (s) {
      if (Math.random() < P.bubbleEdgeBias) {
        var a = Math.random() * 6.2832, d = P.radius * rand(0.72, 0.93);
        s.x = P.center[0] + Math.cos(a) * d; s.z = P.center[1] + Math.sin(a) * d;
      } else randInDisc(s);
    };
    // 食材節點
    var foods = [];
    model.traverse(function (o) {
      if (P.foodNodes.indexOf(o.name) >= 0 && !calm) foods.push({ o: o, p: o.position.clone(), r: o.rotation.clone(), ph: Math.random() * 6.28, f: rand(0.75, 1.3) });
    });
    // 一陣一陣的冒泡節奏：兩個不同頻率的波疊加，再加上隨機
    var burst = function (t) {
      var w = 0.5 + 0.5 * Math.sin(t * 0.9 + Math.sin(t * 0.37) * 2.4) * Math.sin(t * 0.23 + 1.3);
      return (1 - P.burstiness) + P.burstiness * Math.max(0, w * 1.6 - 0.2);
    };
    var spawnRipple = function (x, z, s) {
      if (!rings) return;
      var r = rState[ringNext]; ringNext = (ringNext + 1) % nR;
      r.t = 0; r.x = x; r.z = z; r.s = s;
    };

    function update(dt, intensity) {
      if (!enabled) return;
      dt = Math.min(Math.max(dt || 0, 0), P.maxDelta);
      var I = intensity == null ? 1 : Math.max(0, Math.min(1, intensity));
      time += dt * (calm ? 0.3 : 1);

      // 湯面
      var U = surface.material.uniforms;
      U.uTime.value = time * P.waveSpeed * (calm ? 0.4 : 1);
      U.uIntensity.value = I;

      // 氣泡
      if (bubbles) {
        var B = burst(time), y0 = P.surfaceY;
        for (var i = 0; i < nB; i++) {
          var b = bState[i];
          if (b.life <= 0) {
            b.wait -= dt;
            if (b.wait <= 0) {
              if (Math.random() < I * B) {
                randBubble(b); b.life = rand(P.bubbleLife[0], P.bubbleLife[1]); b.t = 0;
                b.s = rand(P.bubbleMinSize, P.bubbleMaxSize);
              } else b.wait = rand(0.05, 0.4);
            }
            dummy.position.set(0, -1, 0); dummy.scale.setScalar(0);
          } else {
            b.t += dt / b.life;
            if (b.t >= 1) {
              spawnRipple(b.x, b.z, b.s);
              b.life = 0; b.wait = rand(0.02, 0.6) / Math.max(0.15, B);
              dummy.scale.setScalar(0); dummy.position.set(0, -1, 0);
            } else {
              var grow = Math.min(1, b.t / 0.75), e = 1 - Math.pow(1 - grow, 2);
              var d = b.s * (0.25 + 0.75 * e);
              var wob = 1 + Math.sin(time * 30 + i) * 0.06;
              dummy.position.set(b.x, y0 - b.s * 0.15 + b.s * 0.45 * e, b.z);
              dummy.scale.set(d * wob, d / wob, d * wob);
            }
          }
          dummy.updateMatrix(); bubbles.setMatrixAt(i, dummy.matrix);
        }
        bubbles.instanceMatrix.needsUpdate = true;

        for (var j = 0; j < nR; j++) {
          var r = rState[j], a = 0;
          if (r.t < 1) {
            r.t += dt / P.rippleLife;
            var ee = 1 - Math.pow(1 - Math.min(1, r.t), 3);
            var rad = r.s * (0.6 + P.rippleGrow * ee);
            dummy.position.set(r.x, P.surfaceY + 0.0002, r.z); dummy.scale.set(rad, 1, rad);
            a = Math.max(0, 1 - r.t);
          } else { dummy.position.set(0, -1, 0); dummy.scale.setScalar(0); }
          dummy.updateMatrix(); rings.setMatrixAt(j, dummy.matrix);
          rings.instanceColor.setXYZ(j, a, a, a);
        }
        rings.instanceMatrix.needsUpdate = true; rings.instanceColor.needsUpdate = true;
      }

      // 食材浮動
      for (var fi = 0; fi < foods.length; fi++) {
        var F = foods[fi], w = time * P.foodSpeed * F.f + F.ph, amp = I * (0.6 + 0.4 * burst(time + F.ph));
        F.o.position.y = F.p.y + Math.sin(w) * P.foodBob * amp;
        F.o.rotation.x = F.r.x + Math.sin(w * 0.8 + 1.1) * P.foodTilt * amp;
        F.o.rotation.z = F.r.z + Math.cos(w * 0.7) * P.foodTilt * amp;
      }

      // 蒸氣
      var pos = steam.geometry.attributes.position, sz = steam.geometry.attributes.aSize, al = steam.geometry.attributes.aAlpha;
      var spawnP = calm ? 0.35 : (0.25 + 0.75 * I);
      for (var q = 0; q < nS; q++) {
        var s = sState[q];
        if (s.t >= 1) {
          s.wait -= dt;
          if (s.wait <= 0 && Math.random() < spawnP) {
            randInDisc(s); s.t = 0; s.life = rand(P.steamLife[0], P.steamLife[1]) * (calm ? 1.6 : 1); s.ph = Math.random() * 6.28;
          } else if (s.wait <= 0) s.wait = rand(0.1, 0.6);
          al.setX(q, 0); continue;
        }
        s.t += dt / s.life;
        var tt = Math.min(1, s.t), h = P.steamHeight * (1 - Math.pow(1 - tt, 1.6));
        var dr = P.steamDrift * (0.3 + tt);
        var dx = Math.sin(time * 0.9 + s.ph + h * 60) * dr + Math.sin(time * 0.37 + s.ph * 2) * dr * 0.5;
        var dz = Math.cos(time * 0.7 + s.ph * 1.3 + h * 45) * dr * 0.8;
        pos.setXYZ(q, s.x + dx, P.surfaceY + P.steamStart + h, s.z + dz);
        sz.setX(q, P.steamSize[0] + (P.steamSize[1] - P.steamSize[0]) * tt);
        var fade = Math.min(1, tt / 0.18) * Math.pow(1 - tt, 1.4);
        al.setX(q, fade * P.steamOpacity * (calm ? 0.6 : (0.35 + 0.65 * I)));
        if (s.t >= 1) s.wait = rand(0, 0.8);
      }
      pos.needsUpdate = true; sz.needsUpdate = true; al.needsUpdate = true;
    }

    return {
      params: P,
      update: update,
      setEnabled: function (v) { enabled = !!v; root.visible = enabled; },
      setBrothColor: function (c) { surface.material.uniforms.uColor.value.set(c); },
      dispose: function () {
        foods.forEach(function (F) { F.o.position.copy(F.p); F.o.rotation.copy(F.r); });
        model.remove(root);
        root.traverse(function (o) {
          if (o.geometry) o.geometry.dispose();
          if (o.material) { if (o.material.uniforms && o.material.uniforms.uMap) o.material.uniforms.uMap.value.dispose(); o.material.dispose(); }
        });
      }
    };
  };
})();
