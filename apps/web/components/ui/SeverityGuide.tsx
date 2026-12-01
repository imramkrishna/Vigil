import { Gauge } from "lucide-react";
import { Badge, SEVERITY_TONE } from "./Badge";
import { Card } from "./Card";
import { SEVERITY_INFO, SEVERITY_OPTIONS } from "./severity";

/** What SEV-1, SEV-2 and SEV-3 mean, with examples and the expected response. */
export function SeverityGuide() {
  return (
    <Card title="Severity levels" description="How serious a failure is." icon={Gauge}>
      <dl className="space-y-5">
        {SEVERITY_OPTIONS.map(({ value }) => {
          const info = SEVERITY_INFO[value];
          return (
            <div key={value}>
              <dt className="flex items-center gap-2">
                <Badge tone={SEVERITY_TONE[value]} mono>
                  {value}
                </Badge>
                <span className="text-[13px] font-semibold text-fg-strong">{info.label}</span>
              </dt>
              <dd className="mt-2 text-[13px] leading-relaxed text-fg">{info.summary}</dd>
              <dd className="mt-1 text-[12.5px] leading-relaxed text-subtle">For example: {info.examples}</dd>
              <dd className="mt-1 text-[12.5px] leading-relaxed text-subtle">{info.response}</dd>
            </div>
          );
        })}
      </dl>
    </Card>
  );
}
