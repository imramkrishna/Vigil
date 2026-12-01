import type { CSSProperties } from "react";

/** Slow-moving warm glows (crimson → coral → amber) behind the page header. */
const BLADES = [
  {
    position: "-top-28 left-[calc(50%-560px)] h-[420px] w-[1120px]",
    colors: "rgb(255 47 58 / 0.5), rgb(255 107 74 / 0.32) 40%, rgb(255 179 71 / 0.12) 72%",
    tilt: "-24deg",
    dx: "34px",
    dy: "-18px",
    duration: "18s",
  },
  {
    position: "-right-44 top-16 h-[360px] w-[900px]",
    colors: "rgb(255 47 58 / 0.4), rgb(255 107 74 / 0.28) 40%, rgb(255 179 71 / 0.12) 70%",
    tilt: "-17deg",
    dx: "-38px",
    dy: "22px",
    duration: "22s",
  },
  {
    position: "-left-44 top-40 h-[340px] w-[860px]",
    colors: "rgb(255 47 58 / 0.36), rgb(255 107 74 / 0.24) 42%, rgb(255 179 71 / 0.1) 74%",
    tilt: "-31deg",
    dx: "36px",
    dy: "24px",
    duration: "26s",
  },
];

export function AuroraBackground() {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-x-0 top-0 h-[900px] overflow-hidden [mask-image:linear-gradient(to_bottom,#000_50%,transparent)]"
    >
      {BLADES.map((blade) => (
        <div
          key={blade.position}
          className={`aurora-blade ${blade.position}`}
          style={
            {
              background: `radial-gradient(ellipse 66% 50% at 50% 50%, ${blade.colors}, transparent 100%)`,
              "--tilt": blade.tilt,
              "--dx": blade.dx,
              "--dy": blade.dy,
              "--duration": blade.duration,
            } as CSSProperties
          }
        />
      ))}
      <div className="grid-backdrop absolute inset-0" />
    </div>
  );
}
