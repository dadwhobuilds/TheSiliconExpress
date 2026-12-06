import * as THREE from 'three';
import type { EnvironmentalMaterialSet } from '@/materials/EnvironmentalMaterials';
import type { MaterialLibrary } from '@/materials/MaterialLibrary';

/**
 * Shared context passed to PropLibrary builders so all geometries are tracked
 * for clean disposal and materials come from the shared PBR libraries.
 */
export interface PropBuildContext {
  readonly materials: MaterialLibrary;
  readonly envMaterials: EnvironmentalMaterialSet;
  readonly trackGeom: <T extends THREE.BufferGeometry>(geom: T) => T;
}

/**
 * Helper to create a lean beveled extruded rounded rectangle for medium/hero prop
 * bodies, falling back to a crisp 12-tri block for tiny sub-0.03u trim details
 * (slats, straps, louvers, corner guards) to keep scene triangle counts tight.
 */
function createBeveledRectGeom(
  width: number,
  height: number,
  depth: number,
  radius: number,
  bevel = 0.004
): THREE.BufferGeometry {
  if (Math.min(width, height, depth) < 0.032) {
    return new THREE.BoxGeometry(width, height, depth);
  }

  const hw = Math.max(0.002, width * 0.5 - bevel);
  const hh = Math.max(0.002, height * 0.5 - bevel);
  const r = Math.min(radius, hw * 0.45, hh * 0.45);
  const shape = new THREE.Shape();
  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);
  shape.closePath();

  const extrudeDepth = Math.max(0.002, depth - bevel * 2);
  const geom = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    curveSegments: 2,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: bevel,
    bevelSegments: 1,
  });
  geom.translate(0, 0, -extrudeDepth * 0.5);
  return geom;
}

/**
 * Builds a museum-grade miniature station/plaza bench with curved cast-iron
 * scroll side frames, individual wooden seat and backrest slats, and a center armrest.
 * Local origin sits at ground level y = 0.0, facing +Z.
 */
export function buildOrnateBench(
  ctx: PropBuildContext,
  options?: { width?: number; withCenterArmrest?: boolean }
): THREE.Group {
  const width = options?.width ?? 0.48;
  const withCenterArmrest = options?.withCenterArmrest ?? true;
  const bench = new THREE.Group();
  bench.name = 'OrnateBench';

  // Curved cast-iron scroll side frame profile (in YZ plane, extruded along X)
  const frameShape = new THREE.Shape();
  frameShape.moveTo(-0.068, 0.0);
  frameShape.lineTo(-0.048, 0.0);
  frameShape.lineTo(-0.042, 0.088);
  frameShape.lineTo(0.042, 0.088);
  frameShape.lineTo(0.048, 0.0);
  frameShape.lineTo(0.068, 0.0);
  frameShape.lineTo(0.062, 0.105);
  frameShape.quadraticCurveTo(0.072, 0.132, 0.052, 0.145);
  frameShape.quadraticCurveTo(0.02, 0.145, -0.025, 0.118);
  frameShape.lineTo(-0.046, 0.205);
  frameShape.quadraticCurveTo(-0.065, 0.215, -0.068, 0.195);
  frameShape.lineTo(-0.058, 0.105);
  frameShape.closePath();

  const frameGeom = ctx.trackGeom(
    new THREE.ExtrudeGeometry(frameShape, {
      depth: 0.014,
      curveSegments: 3,
      bevelEnabled: true,
      bevelThickness: 0.002,
      bevelSize: 0.002,
      bevelSegments: 1,
    })
  );
  frameGeom.rotateY(Math.PI / 2);

  const halfW = width * 0.5;
  const frameXs = withCenterArmrest ? [-halfW + 0.03, 0, halfW - 0.03] : [-halfW + 0.03, halfW - 0.03];
  for (const fx of frameXs) {
    const frame = new THREE.Mesh(frameGeom, ctx.envMaterials.darkIronCast);
    frame.position.set(fx - 0.007, 0.002, 0);
    bench.add(frame);
  }

  // Brass scroll rosette accents on outer armrests
  const rosetteGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.01, 0.01, 0.022, 6));
  rosetteGeom.rotateZ(Math.PI / 2);
  for (const fx of [-halfW + 0.03, halfW - 0.03]) {
    const ros = new THREE.Mesh(rosetteGeom, ctx.envMaterials.satinBrassAccent);
    ros.position.set(fx, 0.135, 0.052);
    bench.add(ros);
  }

  // Cross tie-rod beneath seat
  const tieGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.006, 0.006, width - 0.06, 5));
  tieGeom.rotateZ(Math.PI / 2);
  const tieRod = new THREE.Mesh(tieGeom, ctx.envMaterials.darkIronCast);
  tieRod.position.set(0, 0.055, 0);
  bench.add(tieRod);

  // 4 Individual hardwood seat slats + 3 backrest slats
  const slatGeom = ctx.trackGeom(new THREE.BoxGeometry(width, 0.012, 0.024));
  for (let i = 0; i < 4; i++) {
    const sz = -0.032 + i * 0.027;
    const slat = new THREE.Mesh(slatGeom, ctx.materials.benchWood);
    slat.position.set(0, 0.104 - i * 0.002, sz);
    slat.rotation.x = 0.05;
    bench.add(slat);
  }

  for (let i = 0; i < 3; i++) {
    const sy = 0.132 + i * 0.028;
    const sz = -0.048 - i * 0.006;
    const slat = new THREE.Mesh(slatGeom, ctx.materials.benchWood);
    slat.position.set(0, sy, sz);
    slat.rotation.x = -1.32;
    bench.add(slat);
  }

  return bench;
}

/**
 * Builds a brass tubular station luggage trolley on 4 caster wheels carrying
 * stacked leather & hardshell suitcases with straps and brass corner guards.
 * Grounded at y = 0.0.
 */
export function buildLuggageTrolleyAndCases(ctx: PropBuildContext): THREE.Group {
  const trolley = new THREE.Group();
  trolley.name = 'StationLuggageTrolley';

  const deck = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.32, 0.022, 0.18)),
    ctx.materials.benchWood
  );
  deck.position.y = 0.055;
  trolley.add(deck);

  const trim = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.335, 0.014, 0.195)),
    ctx.envMaterials.satinBrassAccent
  );
  trim.position.y = 0.05;
  trolley.add(trim);

  // 4 Wheels strictly tangent to y = 0.0 (radius 0.022)
  const wheelGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.022, 0.022, 0.014, 8));
  wheelGeom.rotateX(Math.PI / 2);
  const forkGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.007, 0.009, 0.024, 5));
  for (const wx of [-0.12, 0.12]) {
    for (const wz of [-0.072, 0.072]) {
      const wheel = new THREE.Mesh(wheelGeom, ctx.materials.matteBlackRubber);
      wheel.position.set(wx, 0.022, wz);
      const fork = new THREE.Mesh(forkGeom, ctx.envMaterials.darkIronCast);
      fork.position.set(wx, 0.036, wz);
      trolley.add(wheel, fork);
    }
  }

  // Swept tubular brass luggage rail hoop (lean TubeGeometry)
  const hoopCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(-0.14, 0.06, -0.07),
    new THREE.Vector3(-0.15, 0.24, -0.07),
    new THREE.Vector3(-0.15, 0.27, 0.0),
    new THREE.Vector3(-0.15, 0.24, 0.07),
    new THREE.Vector3(-0.14, 0.06, 0.07),
  ]);
  const hoop = new THREE.Mesh(
    ctx.trackGeom(new THREE.TubeGeometry(hoopCurve, 10, 0.008, 5, false)),
    ctx.envMaterials.satinBrassAccent
  );
  trolley.add(hoop);

  const frontCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.14, 0.06, -0.068),
    new THREE.Vector3(0.155, 0.21, -0.068),
    new THREE.Vector3(0.155, 0.23, 0.0),
    new THREE.Vector3(0.155, 0.21, 0.068),
    new THREE.Vector3(0.14, 0.06, 0.068),
  ]);
  const frontLoop = new THREE.Mesh(
    ctx.trackGeom(new THREE.TubeGeometry(frontCurve, 10, 0.008, 5, false)),
    ctx.envMaterials.satinBrassAccent
  );
  trolley.add(frontLoop);

  const addSuitcase = (
    w: number,
    h: number,
    d: number,
    mat: THREE.Material,
    x: number,
    y: number,
    z: number,
    rotY: number
  ) => {
    const caseGrp = new THREE.Group();
    caseGrp.position.set(x, y, z);
    caseGrp.rotation.y = rotY;

    const shell = new THREE.Mesh(
      ctx.trackGeom(createBeveledRectGeom(w, h, d, 0.01, 0.003)),
      mat
    );
    caseGrp.add(shell);

    // Two leather/brass cinch straps
    const strapGeom = ctx.trackGeom(new THREE.BoxGeometry(0.014, h + 0.006, d + 0.006));
    for (const sx of [-w * 0.26, w * 0.26]) {
      const strap = new THREE.Mesh(strapGeom, ctx.envMaterials.weatheredBronze);
      strap.position.x = sx;
      caseGrp.add(strap);
    }

    // Brass corner guards (top corners)
    const cornerGeom = ctx.trackGeom(new THREE.BoxGeometry(0.02, 0.02, 0.02));
    for (const cx of [-w * 0.46, w * 0.46]) {
      for (const cz of [-d * 0.44, d * 0.44]) {
        const c = new THREE.Mesh(cornerGeom, ctx.envMaterials.satinBrassAccent);
        c.position.set(cx, h * 0.44, cz);
        caseGrp.add(c);
      }
    }

    const handleCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-0.022, h * 0.5, 0),
      new THREE.Vector3(-0.018, h * 0.5 + 0.018, 0),
      new THREE.Vector3(0.018, h * 0.5 + 0.018, 0),
      new THREE.Vector3(0.022, h * 0.5, 0),
    ]);
    const handle = new THREE.Mesh(
      ctx.trackGeom(new THREE.TubeGeometry(handleCurve, 6, 0.004, 4, false)),
      ctx.envMaterials.satinBrassAccent
    );
    caseGrp.add(handle);

    trolley.add(caseGrp);
  };

  addSuitcase(0.17, 0.075, 0.13, ctx.materials.cafeAwning, -0.02, 0.104, 0.0, 0.06);
  addSuitcase(0.13, 0.06, 0.105, ctx.envMaterials.structuralSteel, 0.01, 0.171, 0.005, -0.14);
  addSuitcase(0.095, 0.055, 0.085, ctx.envMaterials.ceramicTan, -0.05, 0.228, -0.01, 0.22);

  return trolley;
}

/**
 * Builds a steel-framed trackside maintenance workbench with bench vise,
 * spare rail tie-plates, wrench rack, lathe-turned oil can, and open red toolbox.
 * Grounded at y = 0.0.
 */
export function buildMaintenanceWorkbenchAndRack(ctx: PropBuildContext): THREE.Group {
  const wb = new THREE.Group();
  wb.name = 'MaintenanceWorkbench';

  const w = 0.52;
  const d = 0.24;
  const topY = 0.22;

  const legGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.011, 0.013, topY, 5));
  for (const lx of [-w * 0.44, w * 0.44]) {
    for (const lz of [-d * 0.4, d * 0.4]) {
      const leg = new THREE.Mesh(legGeom, ctx.envMaterials.structuralSteel);
      leg.position.set(lx, topY * 0.5, lz);
      wb.add(leg);
    }
  }

  const lowerShelf = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(w - 0.04, 0.016, d - 0.04)),
    ctx.envMaterials.darkIronCast
  );
  lowerShelf.position.y = 0.065;
  wb.add(lowerShelf);

  const benchTop = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(w, 0.026, d, 0.008, 0.003)),
    ctx.materials.benchWood
  );
  benchTop.position.y = topY;
  wb.add(benchTop);

  // Rear steel tool pegboard rack
  const backPostGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.009, 0.009, 0.22, 5));
  for (const px of [-w * 0.42, w * 0.42]) {
    const post = new THREE.Mesh(backPostGeom, ctx.envMaterials.structuralSteel);
    post.position.set(px, topY + 0.11, -d * 0.42);
    wb.add(post);
  }
  const pegboard = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(w - 0.04, 0.17, 0.014)),
    ctx.envMaterials.darkIronCast
  );
  pegboard.position.set(0, topY + 0.12, -d * 0.42);
  wb.add(pegboard);

  // 4 Hung wrenches on pegboard rack
  for (let i = 0; i < 4; i++) {
    const len = 0.075 - i * 0.01;
    const wrench = new THREE.Mesh(
      ctx.trackGeom(new THREE.BoxGeometry(0.012, len, 0.006)),
      ctx.materials.brushedSilver
    );
    wrench.position.set(-0.15 + i * 0.036, topY + 0.13, -d * 0.42 + 0.012);
    wb.add(wrench);
  }

  // Benchtop cast-iron vise
  const vise = new THREE.Group();
  vise.position.set(0.18, topY + 0.013, 0.06);
  const viseBase = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.056, 0.038, 0.068, 0.005, 0.002)),
    ctx.envMaterials.darkIronCast
  );
  viseBase.position.y = 0.019;
  const viseJaw = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.048, 0.032, 0.02)),
    ctx.envMaterials.structuralSteel
  );
  viseJaw.position.set(0, 0.042, 0.022);
  const viseHandle = new THREE.Mesh(
    ctx.trackGeom(new THREE.CylinderGeometry(0.003, 0.003, 0.055, 5)),
    ctx.envMaterials.satinBrassAccent
  );
  viseHandle.rotation.z = Math.PI / 2;
  viseHandle.position.set(0, 0.022, 0.046);
  vise.add(viseBase, viseJaw, viseHandle);
  wb.add(vise);

  // Lathe-turned brass oil can with curved spout
  const oilPts = [
    new THREE.Vector2(0.0, 0.0),
    new THREE.Vector2(0.022, 0.0),
    new THREE.Vector2(0.024, 0.018),
    new THREE.Vector2(0.012, 0.034),
    new THREE.Vector2(0.006, 0.042),
    new THREE.Vector2(0.0, 0.042),
  ];
  const oilCan = new THREE.Mesh(
    ctx.trackGeom(new THREE.LatheGeometry(oilPts, 10)),
    ctx.envMaterials.satinBrassAccent
  );
  oilCan.position.set(0.05, topY + 0.013, 0.03);
  const spoutCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.05, topY + 0.054, 0.03),
    new THREE.Vector3(0.062, topY + 0.072, 0.035),
    new THREE.Vector3(0.08, topY + 0.078, 0.04),
  ]);
  const spout = new THREE.Mesh(
    ctx.trackGeom(new THREE.TubeGeometry(spoutCurve, 6, 0.0025, 4, false)),
    ctx.envMaterials.oxidizedCopperPipe
  );
  wb.add(oilCan, spout);

  // Open red steel toolbox
  const toolbox = new THREE.Group();
  toolbox.position.set(-0.14, topY + 0.013, 0.02);
  toolbox.rotation.y = 0.22;
  const tbBody = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.13, 0.048, 0.074, 0.005, 0.002)),
    ctx.materials.cafeAwning
  );
  tbBody.position.y = 0.024;
  const tbLid = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.13, 0.014, 0.074)),
    ctx.materials.cafeAwning
  );
  tbLid.position.set(0, 0.068, -0.044);
  tbLid.rotation.x = -1.1;
  const tbTray = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.11, 0.016, 0.054)),
    ctx.envMaterials.tinnedSolder
  );
  tbTray.position.y = 0.046;
  toolbox.add(tbBody, tbLid, tbTray);
  wb.add(toolbox);

  // Spare rail tie-plates on lower shelf
  const tiePlateGeom = ctx.trackGeom(new THREE.BoxGeometry(0.075, 0.012, 0.065));
  for (let i = 0; i < 3; i++) {
    const plate = new THREE.Mesh(tiePlateGeom, ctx.envMaterials.weatheredBronze);
    plate.position.set(-0.1 + i * 0.095, 0.079, 0.01);
    plate.rotation.y = (i - 1) * 0.14;
    wb.add(plate);
  }

  return wb;
}

/**
 * Builds a Lathe-wound copper wire cable reel on a steel/timber A-frame stand,
 * stenciled timber supply crates, and a portable brass tripod work lamp.
 * Grounded at y = 0.0.
 */
export function buildCableReelAndCrates(ctx: PropBuildContext): THREE.Group {
  const cluster = new THREE.Group();
  cluster.name = 'CableReelAndCratesCluster';

  const reel = new THREE.Group();
  reel.position.set(-0.1, 0, 0);

  const aLegGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.008, 0.01, 0.21, 5));
  for (const sx of [-0.085, 0.085]) {
    for (const [tz, tilt] of [
      [-0.042, 0.22],
      [0.042, -0.22],
    ] as const) {
      const leg = new THREE.Mesh(aLegGeom, ctx.envMaterials.structuralSteel);
      leg.position.set(sx, 0.098, tz);
      leg.rotation.x = tilt;
      reel.add(leg);
    }
  }

  const axle = new THREE.Mesh(
    ctx.trackGeom(new THREE.CylinderGeometry(0.009, 0.009, 0.2, 6)),
    ctx.envMaterials.darkIronCast
  );
  axle.rotation.x = Math.PI / 2;
  axle.rotation.z = Math.PI / 2;
  axle.position.y = 0.165;
  reel.add(axle);

  const flangeGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.095, 0.095, 0.014, 10));
  flangeGeom.rotateZ(Math.PI / 2);
  for (const fx of [-0.064, 0.064]) {
    const fl = new THREE.Mesh(flangeGeom, ctx.materials.benchWood);
    fl.position.set(fx, 0.165, 0);
    reel.add(fl);
  }

  const coilPts = [
    new THREE.Vector2(0.068, -0.056),
    new THREE.Vector2(0.078, -0.042),
    new THREE.Vector2(0.074, -0.024),
    new THREE.Vector2(0.079, 0.0),
    new THREE.Vector2(0.074, 0.024),
    new THREE.Vector2(0.078, 0.042),
    new THREE.Vector2(0.068, 0.056),
  ];
  const coilGeom = ctx.trackGeom(new THREE.LatheGeometry(coilPts, 12));
  coilGeom.rotateZ(Math.PI / 2);
  const coil = new THREE.Mesh(coilGeom, ctx.envMaterials.oxidizedCopperPipe);
  coil.position.y = 0.165;
  reel.add(coil);
  cluster.add(reel);

  const addTimberCrate = (size: number, x: number, y: number, z: number, rotY: number) => {
    const crate = new THREE.Group();
    crate.position.set(x, y, z);
    crate.rotation.y = rotY;

    const core = new THREE.Mesh(
      ctx.trackGeom(createBeveledRectGeom(size, size * 0.84, size, 0.005, 0.002)),
      ctx.materials.benchWood
    );
    crate.add(core);

    const frameGeom = ctx.trackGeom(new THREE.BoxGeometry(size + 0.01, size * 0.14, size + 0.01));
    const frameBot = new THREE.Mesh(frameGeom, ctx.envMaterials.weatheredBronze);
    frameBot.position.y = -size * 0.34;
    const frameTop = new THREE.Mesh(frameGeom, ctx.envMaterials.weatheredBronze);
    frameTop.position.y = size * 0.34;
    crate.add(frameBot, frameTop);

    const stencilPlate = new THREE.Mesh(
      ctx.trackGeom(new THREE.BoxGeometry(size * 0.5, size * 0.22, 0.006)),
      ctx.envMaterials.safetyStripeYellow
    );
    stencilPlate.position.set(0, 0, size * 0.5 + 0.002);
    crate.add(stencilPlate);

    cluster.add(crate);
  };

  addTimberCrate(0.14, 0.13, 0.059, 0.04, 0.18);
  addTimberCrate(0.1, 0.12, 0.16, 0.03, -0.32);

  // Portable brass tripod work lamp
  const tripod = new THREE.Group();
  tripod.position.set(0.06, 0, -0.14);
  const triLegGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.005, 0.006, 0.19, 5));
  for (let i = 0; i < 3; i++) {
    const ang = (i / 3) * Math.PI * 2;
    const leg = new THREE.Mesh(triLegGeom, ctx.envMaterials.satinBrassAccent);
    leg.position.set(Math.cos(ang) * 0.032, 0.09, Math.sin(ang) * 0.032);
    leg.rotation.z = Math.cos(ang) * 0.28;
    leg.rotation.x = -Math.sin(ang) * 0.28;
    tripod.add(leg);
  }
  const mast = new THREE.Mesh(
    ctx.trackGeom(new THREE.CylinderGeometry(0.006, 0.007, 0.14, 5)),
    ctx.envMaterials.structuralSteel
  );
  mast.position.y = 0.22;
  const lampHousing = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.058, 0.042, 0.038, 0.006, 0.002)),
    ctx.envMaterials.safetyStripeYellow
  );
  lampHousing.position.set(0, 0.3, 0);
  lampHousing.rotation.x = 0.24;
  const lampLens = new THREE.Mesh(
    ctx.trackGeom(new THREE.CylinderGeometry(0.018, 0.018, 0.01, 8)),
    ctx.materials.canopyBulb
  );
  lampLens.rotation.x = Math.PI / 2 + 0.24;
  lampLens.position.set(0, 0.296, 0.018);
  tripod.add(mast, lampHousing, lampLens);
  cluster.add(tripod);

  return cluster;
}

/**
 * Builds a louvered steel trackside relay/equipment cabinet with plinth base,
 * hinge pins, latch handle, yellow hazard plate, and side copper conduit.
 * Grounded at y = 0.0.
 */
export function buildEquipmentCabinet(ctx: PropBuildContext): THREE.Group {
  const cab = new THREE.Group();
  cab.name = 'TracksideEquipmentCabinet';

  const plinth = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.32, 0.036, 0.2, 0.006, 0.002)),
    ctx.envMaterials.architecturalStone
  );
  plinth.position.y = 0.018;
  cab.add(plinth);

  const body = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.28, 0.34, 0.17, 0.008, 0.003)),
    ctx.envMaterials.structuralSteel
  );
  body.position.y = 0.205;
  cab.add(body);

  const hood = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.3, 0.024, 0.195)),
    ctx.envMaterials.darkIronCast
  );
  hood.position.set(0, 0.382, 0.004);
  hood.rotation.x = 0.06;
  cab.add(hood);

  const door = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.22, 0.28, 0.012)),
    ctx.envMaterials.darkIronCast
  );
  door.position.set(0, 0.205, 0.084);
  cab.add(door);

  const louverGeom = ctx.trackGeom(new THREE.BoxGeometry(0.15, 0.009, 0.01));
  for (let i = 0; i < 5; i++) {
    const louver = new THREE.Mesh(louverGeom, ctx.envMaterials.structuralSteel);
    louver.position.set(0, 0.255 + i * 0.016, 0.09);
    cab.add(louver);
  }

  const hingeGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.005, 0.005, 0.024, 5));
  for (const hy of [0.12, 0.29]) {
    const hinge = new THREE.Mesh(hingeGeom, ctx.envMaterials.satinBrassAccent);
    hinge.position.set(-0.112, hy, 0.091);
    cab.add(hinge);
  }
  const handle = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.014, 0.036, 0.012)),
    ctx.envMaterials.satinBrassAccent
  );
  handle.position.set(0.088, 0.205, 0.094);
  cab.add(handle);

  const hazard = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(0.06, 0.034, 0.006)),
    ctx.envMaterials.safetyStripeYellow
  );
  hazard.position.set(0, 0.14, 0.092);
  cab.add(hazard);

  const conduitCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.14, 0.24, 0),
    new THREE.Vector3(0.175, 0.22, 0),
    new THREE.Vector3(0.175, 0.01, 0),
  ]);
  const conduit = new THREE.Mesh(
    ctx.trackGeom(new THREE.TubeGeometry(conduitCurve, 8, 0.012, 5, false)),
    ctx.envMaterials.oxidizedCopperPipe
  );
  cab.add(conduit);

  return cab;
}

/**
 * Builds a molded stone/terracotta planter box with brass rim and multi-cluster
 * organic miniature foliage. Grounded at y = 0.0.
 */
export function buildOrganicPlanter(
  ctx: PropBuildContext,
  scale = 0.12
): THREE.Group {
  const planter = new THREE.Group();
  planter.name = 'OrganicMiniaturePlanter';

  const base = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(scale * 1.5, scale * 0.3, scale * 1.5, scale * 0.1, 0.003)),
    ctx.envMaterials.architecturalStone
  );
  base.position.y = scale * 0.15;
  planter.add(base);

  const pot = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(scale * 1.38, scale * 0.92, scale * 1.38, scale * 0.08, 0.003)),
    ctx.materials.terracottaPlanter
  );
  pot.position.y = scale * 0.72;
  planter.add(pot);

  const rim = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(scale * 1.58, scale * 0.22, scale * 1.58)),
    ctx.envMaterials.satinBrassAccent
  );
  rim.position.y = scale * 1.18;
  planter.add(rim);

  const stem = new THREE.Mesh(
    ctx.trackGeom(new THREE.CylinderGeometry(scale * 0.1, scale * 0.14, scale * 0.42, 5)),
    ctx.materials.benchWood
  );
  stem.position.y = scale * 1.35;
  planter.add(stem);

  // Dodecahedron detail 0 (20 tris per cluster) for lean crisp foliage silhouettes
  const bushGeom = ctx.trackGeom(new THREE.DodecahedronGeometry(scale * 0.72, 0));
  const clusters: readonly [number, number, number, number, boolean][] = [
    [0, scale * 1.72, 0, 1.05, false],
    [-scale * 0.44, scale * 1.54, scale * 0.26, 0.74, true],
    [scale * 0.44, scale * 1.56, -scale * 0.24, 0.78, true],
    [scale * 0.14, scale * 2.08, scale * 0.1, 0.64, false],
    [-scale * 0.2, scale * 1.94, -scale * 0.28, 0.6, true],
    [scale * 0.26, scale * 1.82, scale * 0.3, 0.56, false],
  ];
  for (const [ox, oy, oz, sc, midTone] of clusters) {
    const bush = new THREE.Mesh(
      bushGeom,
      midTone ? ctx.materials.foliageMidGreen : ctx.materials.foliageDarkGreen
    );
    bush.position.set(ox, oy, oz);
    bush.scale.set(sc * 1.06, sc * 0.88, sc);
    planter.add(bush);
  }

  return planter;
}

/**
 * Builds an industrial freight cargo staging deck with timber/steel pallet,
 * stenciled component crates, spare copper wire coils, and a miniature steel
 * chain-hoist loading gantry. Grounded at y = 0.0.
 */
export function buildDeliveryZoneCluster(ctx: PropBuildContext): THREE.Group {
  const cluster = new THREE.Group();
  cluster.name = 'FreightDeliveryZoneCluster';

  const pad = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(1.06, 0.024, 0.52, 0.012, 0.003)),
    ctx.envMaterials.architecturalStone
  );
  pad.position.y = 0.012;
  cluster.add(pad);

  const curb = new THREE.Mesh(
    ctx.trackGeom(new THREE.BoxGeometry(1.02, 0.012, 0.036)),
    ctx.envMaterials.safetyStripeYellow
  );
  curb.position.set(0, 0.026, -0.23);
  cluster.add(curb);

  const pallet = new THREE.Group();
  pallet.position.set(-0.26, 0.024, 0.02);
  const runnerGeom = ctx.trackGeom(new THREE.BoxGeometry(0.03, 0.02, 0.32));
  for (const rx of [-0.14, 0, 0.14]) {
    const r = new THREE.Mesh(runnerGeom, ctx.materials.benchWood);
    r.position.set(rx, 0.01, 0);
    pallet.add(r);
  }
  const deckPlankGeom = ctx.trackGeom(new THREE.BoxGeometry(0.34, 0.01, 0.048));
  for (let i = 0; i < 4; i++) {
    const p = new THREE.Mesh(deckPlankGeom, ctx.materials.benchWood);
    p.position.set(0, 0.025, -0.11 + i * 0.074);
    pallet.add(p);
  }

  const crate1 = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.16, 0.13, 0.16, 0.005, 0.002)),
    ctx.materials.benchWood
  );
  crate1.position.set(-0.07, 0.095, -0.02);
  const crate2 = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.12, 0.1, 0.12, 0.005, 0.002)),
    ctx.envMaterials.ceramicTan
  );
  crate2.position.set(0.09, 0.08, 0.04);
  crate2.rotation.y = 0.24;
  const crate3 = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.1, 0.08, 0.1, 0.004, 0.002)),
    ctx.envMaterials.structuralSteel
  );
  crate3.position.set(-0.06, 0.2, -0.01);
  crate3.rotation.y = -0.18;
  pallet.add(crate1, crate2, crate3);
  cluster.add(pallet);

  const gantry = new THREE.Group();
  gantry.position.set(0.24, 0.024, 0.02);

  const postGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.012, 0.014, 0.44, 6));
  for (const gx of [-0.19, 0.19]) {
    for (const [gz, tilt] of [
      [-0.12, 0.16],
      [0.12, -0.16],
    ] as const) {
      const post = new THREE.Mesh(postGeom, ctx.envMaterials.safetyStripeYellow);
      post.position.set(gx, 0.22, gz);
      post.rotation.x = tilt;
      gantry.add(post);
    }
  }

  const beam = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.46, 0.036, 0.044, 0.004, 0.002)),
    ctx.envMaterials.darkIronCast
  );
  beam.position.set(0, 0.44, 0);
  gantry.add(beam);

  const trolleyBlock = new THREE.Mesh(
    ctx.trackGeom(createBeveledRectGeom(0.075, 0.038, 0.056, 0.004, 0.002)),
    ctx.envMaterials.structuralSteel
  );
  trolleyBlock.position.set(0.02, 0.415, 0);
  const cable = new THREE.Mesh(
    ctx.trackGeom(new THREE.CylinderGeometry(0.003, 0.003, 0.14, 5)),
    ctx.envMaterials.tinnedSolder
  );
  cable.position.set(0.02, 0.33, 0);
  gantry.add(trolleyBlock, cable);

  const coilPts = [
    new THREE.Vector2(0.042, 0.0),
    new THREE.Vector2(0.052, 0.015),
    new THREE.Vector2(0.048, 0.045),
    new THREE.Vector2(0.053, 0.075),
    new THREE.Vector2(0.042, 0.095),
  ];
  const spoolCoilGeom = ctx.trackGeom(new THREE.LatheGeometry(coilPts, 12));
  const spoolRimGeom = ctx.trackGeom(new THREE.CylinderGeometry(0.062, 0.062, 0.01, 10));
  for (const [sx, sz] of [
    [-0.08, 0.02],
    [0.08, -0.03],
  ]) {
    const c = new THREE.Mesh(spoolCoilGeom, ctx.envMaterials.oxidizedCopperPipe);
    c.position.set(sx, 0.01, sz);
    const bot = new THREE.Mesh(spoolRimGeom, ctx.envMaterials.darkIronCast);
    bot.position.set(sx, 0.005, sz);
    const top = new THREE.Mesh(spoolRimGeom, ctx.envMaterials.darkIronCast);
    top.position.set(sx, 0.105, sz);
    gantry.add(c, bot, top);
  }

  cluster.add(gantry);
  return cluster;
}
