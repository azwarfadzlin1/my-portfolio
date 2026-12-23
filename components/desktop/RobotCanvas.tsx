"use client";

import { useRef, type MutableRefObject } from "react";
import { Canvas, useFrame } from "@react-three/fiber";
import * as THREE from "three";

export type CompanionMood =
  | "idle"
  | "curious"
  | "thinking"
  | "happy"
  | "celebrate"
  | "sleepy"
  | "wave";

type RobotProps = {
  mood: MutableRefObject<CompanionMood>;
  pointer: MutableRefObject<{ x: number; y: number }>;
  reduced: boolean;
};

// Glow colour of the eyes, antenna and chest light for each mood.
const GLOW: Record<CompanionMood, THREE.Color> = {
  idle: new THREE.Color("#5ee0ff"),
  curious: new THREE.Color("#8af3ff"),
  thinking: new THREE.Color("#ffd166"),
  happy: new THREE.Color("#7dffb2"),
  celebrate: new THREE.Color("#ff8bd1"),
  sleepy: new THREE.Color("#5b7a99"),
  wave: new THREE.Color("#5ee0ff"),
};

const SHELL = "#f3f6fb";
const ACCENT = "#0869d4";

function Robot({ mood, pointer, reduced }: RobotProps) {
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const eyes = useRef<THREE.Group>(null);
  const eyeL = useRef<THREE.Mesh>(null);
  const eyeR = useRef<THREE.Mesh>(null);
  const armA = useRef<THREE.Group>(null);
  const armB = useRef<THREE.Group>(null);
  const tip = useRef<THREE.Mesh>(null);
  const shadow = useRef<THREE.Mesh>(null);
  // 0 left eye, 1 right eye, 2 antenna tip, 3 chest light
  const glow = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const pose = useRef({ eye: 1, armA: 0.18, armB: -0.18, droop: 0, jump: 0 });

  useFrame((state, delta) => {
    if (reduced) return;
    const t = state.clock.elapsedTime;
    const m = mood.current;
    const p = pointer.current;
    const s = pose.current;
    const damp = THREE.MathUtils.damp;

    const sleepy = m === "sleepy";
    const celebrate = m === "celebrate";
    const thinking = m === "thinking";
    const waving = m === "wave";
    const happy = m === "happy";
    const curious = m === "curious";

    // Eyes: blink every few seconds, squint when happy, almost shut when sleepy.
    const blink = !sleepy && t % 4.4 < 0.12 ? 0.12 : 1;
    const eyeTarget =
      (sleepy ? 0.14 : happy ? 0.5 : celebrate ? 1.2 : thinking ? 0.85 : curious ? 1.15 : 1) * blink;
    s.eye = damp(s.eye, eyeTarget, 14, delta);
    if (eyeL.current) eyeL.current.scale.y = s.eye;
    if (eyeR.current) eyeR.current.scale.y = s.eye;

    // Arms: wave, cheer, hold a hand up while thinking, or hang loose.
    const armATarget = waving
      ? 2.3 + Math.sin(t * 9) * 0.35
      : happy
        ? 2.0 + Math.sin(t * 5) * 0.2
        : celebrate
          ? 2.6 + Math.sin(t * 10) * 0.3
          : thinking
            ? 1.15
            : sleepy
              ? 0.08
              : 0.18 + Math.sin(t * 1.4) * 0.04;
    const armBTarget = celebrate
      ? -2.6 - Math.sin(t * 10 + 1) * 0.3
      : sleepy
        ? -0.08
        : -0.18 - Math.sin(t * 1.3) * 0.04;
    s.armA = damp(s.armA, armATarget, 9, delta);
    s.armB = damp(s.armB, armBTarget, 9, delta);
    if (armA.current) armA.current.rotation.z = s.armA;
    if (armB.current) armB.current.rotation.z = s.armB;

    // Floating bob, plus a hop when celebrating.
    s.jump = damp(s.jump, celebrate ? Math.abs(Math.sin(t * 7)) * 0.4 : 0, 12, delta);
    s.droop = damp(s.droop, sleepy ? 1 : 0, 3, delta);
    if (root.current) {
      root.current.position.y = Math.sin(t * (sleepy ? 0.9 : 1.7)) * (sleepy ? 0.02 : 0.06) + s.jump;
      root.current.rotation.z = damp(root.current.rotation.z, celebrate ? Math.sin(t * 10) * 0.08 : 0, 8, delta);
    }
    if (shadow.current) shadow.current.scale.setScalar(Math.max(0.4, 1 - s.jump * 0.8));

    // Look at the cursor.
    const lookX = sleepy ? 0 : p.x;
    const lookY = sleepy ? 0 : p.y;
    if (head.current) {
      head.current.rotation.y = damp(head.current.rotation.y, lookX * 0.6 + (thinking ? Math.sin(t * 1.5) * 0.25 : 0), 7, delta);
      head.current.rotation.x = damp(head.current.rotation.x, -lookY * 0.35 + s.droop * 0.5, 7, delta);
      head.current.rotation.z = damp(
        head.current.rotation.z,
        thinking ? Math.sin(t * 2.2) * 0.1 : curious ? 0.14 : celebrate ? 0 : -lookX * 0.05,
        6,
        delta,
      );
    }
    if (body.current) body.current.rotation.y = damp(body.current.rotation.y, lookX * 0.2, 5, delta);
    if (eyes.current) {
      eyes.current.position.x = damp(eyes.current.position.x, lookX * 0.06, 10, delta);
      eyes.current.position.y = damp(eyes.current.position.y, 0.02 + lookY * 0.04, 10, delta);
    }

    // Glow colour follows the mood.
    const target = GLOW[m];
    const k = 1 - Math.exp(-delta * 8);
    for (const mat of glow.current) mat?.color.lerp(target, k);
    if (tip.current) tip.current.scale.setScalar(thinking ? 1 + Math.sin(t * 8) * 0.3 : 1 + Math.sin(t * 2) * 0.05);
  });

  const shell = <meshStandardMaterial color={SHELL} roughness={0.35} metalness={0.05} />;
  const accent = <meshStandardMaterial color={ACCENT} roughness={0.4} metalness={0.1} />;

  return (
    <>
      <mesh ref={shadow} position={[0, -1.28, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.7, 32]} />
        <meshBasicMaterial color="#000000" transparent opacity={0.16} depthWrite={false} />
      </mesh>

      <group ref={root}>
        <group ref={body}>
          {/* torso */}
          <mesh position={[0, -0.55, 0]}>
            <capsuleGeometry args={[0.42, 0.3, 6, 20]} />
            {shell}
          </mesh>
          <mesh position={[0, -0.85, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.39, 0.035, 12, 40]} />
            {accent}
          </mesh>
          <mesh position={[0, -0.45, 0.39]} scale={[1, 1, 0.3]}>
            <sphereGeometry args={[0.1, 16, 16]} />
            <meshBasicMaterial ref={(mat) => { glow.current[3] = mat; }} color="#5ee0ff" />
          </mesh>

          {/* arms */}
          <group ref={armA} position={[0.52, -0.3, 0]}>
            <mesh position={[0, -0.22, 0]}>
              <capsuleGeometry args={[0.1, 0.26, 6, 14]} />
              {shell}
            </mesh>
            <mesh position={[0, -0.5, 0]}>
              <sphereGeometry args={[0.13, 18, 18]} />
              {accent}
            </mesh>
          </group>
          <group ref={armB} position={[-0.52, -0.3, 0]}>
            <mesh position={[0, -0.22, 0]}>
              <capsuleGeometry args={[0.1, 0.26, 6, 14]} />
              {shell}
            </mesh>
            <mesh position={[0, -0.5, 0]}>
              <sphereGeometry args={[0.13, 18, 18]} />
              {accent}
            </mesh>
          </group>
        </group>

        {/* head */}
        <group ref={head} position={[0, 0.78, 0]}>
          <mesh scale={[1.18, 0.98, 1]}>
            <sphereGeometry args={[0.82, 40, 40]} />
            {shell}
          </mesh>
          <mesh position={[0, 0, 0.44]} scale={[1.12, 0.82, 0.55]}>
            <sphereGeometry args={[0.74, 40, 40]} />
            <meshStandardMaterial color="#0e1a2e" roughness={0.15} metalness={0.4} />
          </mesh>
          <group ref={eyes} position={[0, 0.02, 0.84]}>
            <mesh ref={eyeL} position={[-0.28, 0, 0]}>
              <capsuleGeometry args={[0.07, 0.13, 4, 10]} />
              <meshBasicMaterial ref={(mat) => { glow.current[0] = mat; }} color="#5ee0ff" />
            </mesh>
            <mesh ref={eyeR} position={[0.28, 0, 0]}>
              <capsuleGeometry args={[0.07, 0.13, 4, 10]} />
              <meshBasicMaterial ref={(mat) => { glow.current[1] = mat; }} color="#5ee0ff" />
            </mesh>
          </group>

          {/* ear pods */}
          <mesh position={[-1.0, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.17, 0.17, 0.14, 24]} />
            {accent}
          </mesh>
          <mesh position={[1.0, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.17, 0.17, 0.14, 24]} />
            {accent}
          </mesh>

          {/* antenna */}
          <mesh position={[0, 0.97, 0]}>
            <cylinderGeometry args={[0.02, 0.02, 0.3, 10]} />
            <meshStandardMaterial color="#9aa8bd" roughness={0.5} />
          </mesh>
          <mesh ref={tip} position={[0, 1.17, 0]}>
            <sphereGeometry args={[0.08, 16, 16]} />
            <meshBasicMaterial ref={(mat) => { glow.current[2] = mat; }} color="#5ee0ff" />
          </mesh>
        </group>
      </group>
    </>
  );
}

export default function RobotCanvas({ mood, pointer, reduced }: RobotProps) {
  return (
    <Canvas
      camera={{ position: [0, 0.45, 8.2], fov: 30 }}
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
      frameloop={reduced ? "demand" : "always"}
      style={{ pointerEvents: "none" }}
      aria-hidden="true"
    >
      <ambientLight intensity={1.1} />
      <directionalLight position={[2, 3, 4]} intensity={1.7} />
      <directionalLight position={[-3, 1, 2]} intensity={0.5} color="#bcd7ff" />
      <Robot mood={mood} pointer={pointer} reduced={reduced} />
    </Canvas>
  );
}
