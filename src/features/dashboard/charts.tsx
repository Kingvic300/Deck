import { Area, AreaChart, ResponsiveContainer, YAxis } from "recharts";
import type { ReactNode } from "react";

/**
 * Live history line. Straight segments (no smoothing, which invents values between samples),
 * a faint fill, and a caption with the time span and scale so the shape can be read.
 */
export function Spark({
  data,
  keys,
  max,
  span,
  scale,
  height = 48,
}: {
  data: Record<string, number>[];
  keys: { key: string; color: string; dashed?: boolean }[];
  max?: number;
  span: ReactNode;
  scale: ReactNode;
  height?: number;
}) {
  return (
    <div>
      <div style={{ height }} className="w-full border-b border-line">
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={data} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
            <YAxis hide domain={[0, max ?? "auto"]} />
            {keys.map(({ key, color, dashed }) => (
              <Area
                key={key}
                type="linear"
                dataKey={key}
                stroke={color}
                strokeWidth={1.25}
                strokeDasharray={dashed ? "3 2" : undefined}
                fill={color}
                fillOpacity={dashed ? 0 : 0.08}
                isAnimationActive={false}
                dot={false}
              />
            ))}
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <div className="num mt-1 flex justify-between text-meta text-fg-3">
        <span>{span}</span>
        <span>{scale}</span>
      </div>
    </div>
  );
}
