import { forwardRef } from "react";
import type { LucideProps } from "lucide-react";

type Artwork = { viewBox: string; body: string };

export function createSourceIconFactory<Name extends string>(artwork: Readonly<Record<Name, Artwork>>) {
  return function sourceIcon(names: readonly Name[], mirrorX = false, mirrorY = false) {
    return forwardRef<SVGSVGElement, LucideProps>(function SourceIcon({ size = 16, absoluteStrokeWidth: _absoluteStrokeWidth, ...props }, ref) {
      const name = names.length === 2 && Number(size) >= 20 ? names[1] : names[0];
      const icon = artwork[name];
      return <svg ref={ref} width={size} height={size} viewBox={icon.viewBox} fill="none" xmlns="http://www.w3.org/2000/svg"
        data-source-icon={name} {...props}>
        <g transform={mirrorX || mirrorY ? `translate(${mirrorX ? icon.viewBox.split(" ")[2] : 0} ${mirrorY ? icon.viewBox.split(" ")[3] : 0}) scale(${mirrorX ? -1 : 1} ${mirrorY ? -1 : 1})` : undefined}
          dangerouslySetInnerHTML={{ __html: icon.body }} />
      </svg>;
    });
  };
}
