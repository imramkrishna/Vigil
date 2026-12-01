"use client";

import { useEffect, useState, type SubmitEvent } from "react";
import { LoaderCircle, Siren, Sparkles } from "lucide-react";
import { createIncident, listServices, type EvaluationResult, type ServiceRow } from "@/lib/api";
import { Field, Select, TextArea } from "@/components/ui/form";
import { Modal } from "@/components/ui/Modal";
import { Notice } from "@/components/ui/Notice";
import { SegmentedControl } from "@/components/ui/SegmentedControl";
import { SEVERITY_INFO, SEVERITY_OPTIONS } from "@/components/ui/severity";
import type { Severity } from "@/types/vigil";

interface NewIncidentModalProps {
  onClose: () => void;
  onCreated: (result: EvaluationResult) => void;
}

/** Declares an incident and runs a failure evaluation on it. */
export function NewIncidentModal({ onClose, onCreated }: NewIncidentModalProps) {
  const [summary, setSummary] = useState("");
  const [severity, setSeverity] = useState<Severity>("SEV-2");
  const [services, setServices] = useState<ServiceRow[]>([]);
  const [serviceId, setServiceId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listServices()
      .then(setServices)
      .catch(() => {});
  }, []);

  const submit = async (e: SubmitEvent) => {
    e.preventDefault();
    const text = summary.trim();
    if (!text || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      onCreated(
        await createIncident({
          title: text.slice(0, 100),
          severity,
          symptomSummary: text,
          serviceId: serviceId || undefined,
        })
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "The evaluation failed. Try again.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      title="New incident"
      description="Vigil will check recent deploys, live logs and your runbooks."
      icon={Siren}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <button type="button" onClick={onClose} className="btn btn-ghost">
            Cancel
          </button>
          <button type="submit" disabled={submitting || !summary.trim()} className="btn btn-accent">
            {submitting ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <Sparkles className="h-4 w-4" />
            )}
            {submitting ? "Investigating…" : "Start investigation"}
          </button>
        </>
      }
    >
      <div className="space-y-5">
        <Field
          label="What's failing?"
          htmlFor="incident-summary"
          hint="Name the service, the error, and when it started."
        >
          <TextArea
            id="incident-summary"
            autoFocus
            required
            rows={3}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
            placeholder="checkout-api returns 502s in eu-west-1 since the 14:05 deploy"
            aria-describedby="incident-summary-hint"
          />
        </Field>

        <fieldset>
          <legend className="mb-1.5 text-[13px] font-medium text-fg">Severity</legend>
          <SegmentedControl
            label="Severity"
            options={SEVERITY_OPTIONS}
            value={severity}
            onChange={setSeverity}
          />
          <p aria-live="polite" className="mt-2 text-[12.5px] leading-relaxed text-subtle">
            <span className="font-medium text-fg">{SEVERITY_INFO[severity].label}:</span>{" "}
            {SEVERITY_INFO[severity].summary} For example: {SEVERITY_INFO[severity].examples}
          </p>
        </fieldset>

        {services.length > 0 && (
          <Field
            label="Service"
            htmlFor="incident-service"
            optional
            hint="Vigil reads this service's logs and deploys first."
          >
            <Select
              id="incident-service"
              value={serviceId}
              onChange={(e) => setServiceId(e.target.value)}
              aria-describedby="incident-service-hint"
            >
              <option value="">Not sure, let Vigil find it</option>
              {services.map((service) => (
                <option key={service.id} value={service.id}>
                  {service.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Modal>
  );
}
