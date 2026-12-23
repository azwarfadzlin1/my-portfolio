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
  motion?: MutableRefObject<{ vx: number; vy: number; dragging?: boolean; peeking?: boolean }>;
  reduced: boolean;
};

const GLOW: Record<CompanionMood, THREE.Color> = {
  idle: new THREE.Color("#63e6ff"),
  curious: new THREE.Color("#8ef4ff"),
  thinking: new THREE.Color("#ffd166"),
  happy: new THREE.Color("#63e6ff"),
  celebrate: new THREE.Color("#7dffcb"),
  sleepy: new THREE.Color("#5b7a99"),
  wave: new THREE.Color("#63e6ff"),
};

const SHELL = "#f5f8fd";
const ACCENT = "#5b95e0";
const POD_BODY = "#c8d5e8";
const clampTilt = (v: number) => Math.max(-0.26, Math.min(0.26, v));

function Robot({ mood, pointer, motion, reduced }: RobotProps) {
  const root = useRef<THREE.Group>(null);
  const body = useRef<THREE.Group>(null);
  const head = useRef<THREE.Group>(null);
  const face = useRef<THREE.Group>(null);
  const eyeL = useRef<THREE.Group>(null);
  const eyeR = useRef<THREE.Group>(null);
  const smile = useRef<THREE.Mesh>(null);
  const armA = useRef<THREE.Group>(null);
  const armB = useRef<THREE.Group>(null);
  const tip = useRef<THREE.Mesh>(null);
  const shadow = useRef<THREE.Mesh>(null);
  const glow = useRef<(THREE.MeshBasicMaterial | null)[]>([]);
  const pose = useRef({ eye: 1, armA: 0.22, armB: -0.22, droop: 0, jump: 0, peekTilt: 0 });

  useFrame((state, delta) => {
    if (reduced) return;
    const t = state.clock.elapsedTime;
    const m = mood.current;
    const p = pointer.current;
    const s = pose.current;
    const damp = THREE.MathUtils.damp;

    const v = motion?.current;
    const vx = v?.vx ?? 0;
    const vy = v?.vy ?? 0;
    const speed = Math.min(1, Math.hypot(vx, vy));
    const dragging = Boolean(v?.dragging);
    const peeking = Boolean(v?.peeking);
    const stride = speed > 0.06 && !dragging && !peeking ? Math.sin(t * 11) * 0.45 * speed : 0;

    const sleepy = m === "sleepy";
    const celebrate = m === "celebrate";
    const thinking = m === "thinking";
    const waving = m === "wave";
    const happy = m === "happy";
    const curious = m === "curious";

    // Periodic gentle blink on the curved happy eye arcs
    const blink = !sleepy && t % 4.6 < 0.12 ? 0.15 : 1;
    const eyeTarget = (sleepy ? 0.22 : celebrate ? 1.15 : thinking ? 0.85 : 1) * blink;
    s.eye = damp(s.eye, eyeTarget, 14, delta);
    if (eyeL.current) eyeL.current.scale.y = s.eye;
    if (eyeR.current) eyeR.current.scale.y = s.eye;
    if (smile.current) {
      const smileScale = sleepy ? 0.4 : thinking ? 0.55 : happy || celebrate || peeking ? 1.08 : 0.95;
      smile.current.scale.setScalar(damp(smile.current.scale.x, smileScale, 10, delta));
    }

    // Arms: playful wave when peeking from behind the chat sheet, dragging, or greeting
    const armATarget = dragging
      ? 2.15 + Math.sin(t * 12) * 0.25
      : waving || (peeking && happy)
        ? 2.35 + Math.sin(t * 8) * 0.3
        : peeking
          ? 0.55 + Math.sin(t * 2.2) * 0.12
          : happy
            ? 2.05 + Math.sin(t * 5) * 0.2
            : celebrate
              ? 2.6 + Math.sin(t * 10) * 0.3
              : thinking
                ? 1.15
                : sleepy
                  ? 0.08
                  : 0.22 + Math.sin(t * 1.4) * 0.04 + stride;

    const armBTarget = dragging
      ? -2.15 - Math.sin(t * 12 + 0.8) * 0.25
      : peeking
        ? -2.32 - Math.sin(t * 3.8) * 0.18
        : celebrate
          ? -2.6 - Math.sin(t * 10 + 1) * 0.3
          : sleepy
            ? -0.08
            : -0.22 - Math.sin(t * 1.3) * 0.04 - stride;

    s.armA = damp(s.armA, armATarget, 9, delta);
    s.armB = damp(s.armB, armBTarget, 9, delta);
    if (armA.current) armA.current.rotation.z = s.armA;
    if (armB.current) armB.current.rotation.z = s.armB;

    const walkBounce = speed > 0.06 && !peeking ? Math.abs(Math.sin(t * 11)) * 0.11 * speed : 0;
    s.jump = damp(
      s.jump,
      (celebrate ? Math.abs(Math.sin(t * 7)) * 0.38 : 0) + (dragging ? 0.16 : walkBounce),
      12,
      delta,
    );
    s.droop = damp(s.droop, sleepy ? 1 : 0, 3, delta);
    s.peekTilt = damp(s.peekTilt, peeking ? 0.27 : 0, 7, delta);

    if (root.current) {
      root.current.position.y =
        Math.sin(t * (sleepy ? 0.9 : 1.7)) * (sleepy ? 0.02 : 0.055) + s.jump;
      const tiltTarget = celebrate
        ? Math.sin(t * 10) * 0.08
        : peeking
          ? s.peekTilt
          : clampTilt(-vx * 0.22);
      root.current.rotation.z = damp(root.current.rotation.z, tiltTarget, 8, delta);
      root.current.rotation.x = damp(root.current.rotation.x, peeking ? 0.04 : clampTilt(vy * 0.14), 8, delta);
    }
    if (shadow.current) {
      shadow.current.visible = !peeking;
      shadow.current.scale.setScalar(Math.max(0.4, 1 - s.jump * 0.8));
    }

    const lookX = sleepy ? 0 : peeking ? Math.min(0.06, p.x * 0.5) : p.x;
    const lookY = sleepy ? 0 : peeking ? p.y * 0.45 : p.y;
    if (head.current) {
      head.current.rotation.y = damp(
        head.current.rotation.y,
        lookX * 0.52 + (thinking ? Math.sin(t * 1.5) * 0.22 : peeking ? -0.06 : 0),
        7,
        delta,
      );
      head.current.rotation.x = damp(
        head.current.rotation.x,
        -lookY * 0.32 + s.droop * 0.45,
        7,
        delta,
      );
      head.current.rotation.z = damp(
        head.current.rotation.z,
        thinking ? Math.sin(t * 2.2) * 0.1 : curious ? 0.12 : -lookX * 0.05,
        6,
        delta,
      );
    }
    if (body.current) {
      body.current.rotation.y = damp(body.current.rotation.y, lookX * 0.18, 5, delta);
    }
    if (face.current) {
      face.current.position.x = damp(face.current.position.x, lookX * 0.06, 10, delta);
      face.current.position.y = damp(face.current.position.y, 0.03 + lookY * 0.04, 10, delta);
    }

    const target = GLOW[m];
    const k = 1 - Math.exp(-delta * 8);
    for (const mat of glow.current) mat?.color.lerp(target, k);
    if (tip.current) {
      tip.current.scale.setScalar(
        thinking ? 1 + Math.sin(t * 8) * 0.28 : 1 + Math.sin(t * 2) * 0.05,
      );
    }
  });

  const shell = <meshStandardMaterial color={SHELL} roughness={0.22} metalness={0.06} />;
  const accent = <meshStandardMaterial color={ACCENT} roughness={0.32} metalness={0.12} />;
  const podMat = <meshStandardMaterial color={POD_BODY} roughness={0.3} metalness={0.1} />;

  return (
    <>
      <mesh ref={shadow} position={[0, -1.28, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <circleGeometry args={[0.68, 32]} />
        <meshBasicMaterial color="#0f172a" transparent opacity={0.13} depthWrite={false} />
      </mesh>

      <group ref={root}>
        <group ref={body}>
          {/* Smooth rounded porcelain torso + soft blue collar & waist band */}
          <mesh position={[0, -0.08, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.3, 0.045, 12, 36]} />
            {accent}
          </mesh>
          <mesh position={[0, -0.54, 0]}>
            <capsuleGeometry args={[0.42, 0.28, 8, 24]} />
            {shell}
          </mesh>
          <mesh position={[0, -0.62, 0]} rotation={[Math.PI / 2, 0, 0]}>
            <torusGeometry args={[0.415, 0.032, 12, 40]} />
            {podMat}
          </mesh>

          {/* Rounded arms */}
          <group ref={armA} position={[0.52, -0.28, 0]}>
            <mesh position={[0, -0.22, 0]}>
              <capsuleGeometry args={[0.105, 0.24, 6, 16]} />
              {shell}
            </mesh>
            <mesh position={[0, -0.46, 0]}>
              <sphereGeometry args={[0.125, 18, 18]} />
              {podMat}
            </mesh>
          </group>
          <group ref={armB} position={[-0.52, -0.28, 0]}>
            <mesh position={[0, -0.22, 0]}>
              <capsuleGeometry args={[0.105, 0.24, 6, 16]} />
              {shell}
            </mesh>
            <mesh position={[0, -0.46, 0]}>
              <sphereGeometry args={[0.125, 18, 18]} />
              {podMat}
            </mesh>
          </group>
        </group>

        {/* Glossy white rounded head + deep dark visor + glowing curved happy eyes & smile */}
        <group ref={head} position={[0, 0.78, 0]}>
          <mesh scale={[1.2, 1.0, 1.02]}>
            <sphereGeometry args={[0.82, 44, 44]} />
            {shell}
          </mesh>
          <mesh position={[0, -0.01, 0.45]} scale={[1.13, 0.82, 0.56]}>
            <sphereGeometry args={[0.74, 44, 44]} />
            <meshStandardMaterial color="#0b1526" roughness={0.12} metalness={0.35} />
          </mesh>

          {/* Cute curved happy eyes (◠ ◠) and glowing smile (◡) */}
          <group ref={face} position={[0, 0.03, 0.86]}>
            <group ref={eyeL} position={[-0.27, 0.06, 0]}>
              <mesh rotation={[0, 0, Math.PI * 0.08]}>
                <torusGeometry args={[0.115, 0.036, 14, 28, Math.PI * 0.84]} />
                <meshBasicMaterial ref={(mat) => { glow.current[0] = mat; }} color="#63e6ff" />
              </mesh>
            </group>
            <group ref={eyeR} position={[0.27, 0.06, 0]}>
              <mesh rotation={[0, 0, Math.PI * 0.08]}>
                <torusGeometry args={[0.115, 0.036, 14, 28, Math.PI * 0.84]} />
                <meshBasicMaterial ref={(mat) => { glow.current[1] = mat; }} color="#63e6ff" />
              </mesh>
            </group>
            <mesh ref={smile} position={[0, -0.13, -0.01]} rotation={[0, 0, Math.PI * 1.12]}>
              <torusGeometry args={[0.105, 0.026, 12, 24, Math.PI * 0.76]} />
              <meshBasicMaterial ref={(mat) => { glow.current[3] = mat; }} color="#63e6ff" />
            </mesh>
          </group>

          {/* Sleek rounded ear pods */}
          <mesh position={[-1.01, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.18, 0.18, 0.14, 24]} />
            {podMat}
          </mesh>
          <mesh position={[1.01, 0, 0]} rotation={[0, 0, Math.PI / 2]}>
            <cylinderGeometry args={[0.18, 0.18, 0.14, 24]} />
            {podMat}
          </mesh>

          {/* Antenna with glowing tip */}
          <mesh position={[0, 0.96, 0]}>
            <cylinderGeometry args={[0.026, 0.032, 0.28, 12]} />
            {podMat}
          </mesh>
          <mesh ref={tip} position={[0, 1.15, 0]}>
            <sphereGeometry args={[0.085, 18, 18]} />
            <meshBasicMaterial ref={(mat) => { glow.current[2] = mat; }} color="#63e6ff" />
          </mesh>
        </group>
      </group>
    </>
  );
}

export default function RobotCanvas({ mood, pointer, motion, reduced }: RobotProps) {
  return (
    <Canvas
      camera={{ position: [0, 0.45, 8.2], fov: 30 }}
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
      frameloop={reduced ? "demand" : "always"}
      style={{ pointerEvents: "none" }}
      aria-hidden="true"
    >
      <ambientLight intensity={1.15} />
      <directionalLight position={[2.2, 3.4, 4.2]} intensity={1.75} />
      <directionalLight position={[-3, 1.2, 2.2]} intensity={0.55} color="#c7dfff" />
      <Robot mood={mood} pointer={pointer} motion={motion} reduced={reduced} />
    </Canvas>
  );
}
