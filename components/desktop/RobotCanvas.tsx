"use client";

import { useEffect, useMemo, useRef, type MutableRefObject } from "react";
import { Canvas, useFrame, useLoader } from "@react-three/fiber";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { clone } from "three/examples/jsm/utils/SkeletonUtils.js";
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

const poses: Record<CompanionMood, string> = {
  idle: "Idle", curious: "Yes", thinking: "Standing", happy: "ThumbsUp",
  celebrate: "Dance", sleepy: "Sitting", wave: "Wave",
};

function Robot({ mood, pointer, motion, reduced }: RobotProps) {
  const asset = useLoader(GLTFLoader, "/models/desk-robot.glb");
  const robot = useMemo(() => clone(asset.scene), [asset]);
  const mixer = useMemo(() => new THREE.AnimationMixer(robot), [robot]);
  const active = useRef<THREE.AnimationAction | null>(null);
  const pivot = useRef<THREE.Group>(null);
  const frame = useMemo(() => {
    const bounds = new THREE.Box3().setFromObject(asset.scene, true);
    const size = bounds.getSize(new THREE.Vector3());
    const center = bounds.getCenter(new THREE.Vector3());
    const scale = 3.4 / Math.max(size.x, size.y);
    return { scale, position: center.multiplyScalar(-scale) };
  }, [asset]);

  useEffect(() => () => {
    mixer.stopAllAction();
    mixer.uncacheRoot(robot);
    active.current = null;
  }, [mixer, robot]);

  useFrame((_, delta) => {
    const speed = Math.abs(motion?.current.vx ?? 0) + Math.abs(motion?.current.vy ?? 0);
    const name = reduced ? "Idle" : speed > 0.15 ? "Walking" : poses[mood.current];
    if (active.current?.getClip().name !== name) {
      const clip = THREE.AnimationClip.findByName(asset.animations, name);
      if (clip) {
        active.current?.fadeOut(0.18);
        active.current = mixer.clipAction(clip).reset().fadeIn(reduced ? 0 : 0.18).play();
      }
    }
    mixer.update(reduced ? 0 : Math.min(delta, 0.08));
    if (!reduced && pivot.current) {
      pivot.current.rotation.y = THREE.MathUtils.damp(pivot.current.rotation.y,
        pointer.current.x * 0.28 + (motion?.current.vx ?? 0) * 0.55, 6, delta);
    }
  });
  return <group ref={pivot}><primitive object={robot} scale={frame.scale} position={frame.position} /></group>;
}

export default function RobotCanvas({ mood, pointer, motion, reduced }: RobotProps) {
  return (
    <Canvas
      camera={{ position: [0, 0.4, 8.2], fov: 29 }}
      dpr={[1, 2]}
      gl={{ antialias: true, alpha: true, powerPreference: "low-power" }}
      frameloop={reduced ? "demand" : "always"}
      style={{ pointerEvents: "none" }}
      aria-hidden="true"
    >
      <hemisphereLight args={["#ffffff", "#91add7", 1.65]} />
      <directionalLight position={[-2, 3, -3]} intensity={2.3} color="#acdfff" />
      <directionalLight position={[2.2, 3.4, 4.2]} intensity={1.75} />
      <directionalLight position={[-3, 1.2, 2.2]} intensity={0.55} color="#c7dfff" />
      <Robot mood={mood} pointer={pointer} motion={motion} reduced={reduced} />
    </Canvas>
  );
}
