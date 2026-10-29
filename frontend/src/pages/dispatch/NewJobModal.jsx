import { useEffect, useState } from "react";
import { api } from "../../api";
import { Button, ErrorNote, Field, Modal, Spinner } from "../../components/ui";

const EMPTY = { name: "", phone: "", street: "", unit: "", zip_code: "", service_code: "", description: "", language: "en", dispatcher_notes: "" };

export function JobFields({ form, setForm, services, hideNotes = false }) {
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Customer name">{(p) => <input {...p} className="field" value={form.name} onChange={set("name")} />}</Field>
      <Field label="Phone">{(p) => <input {...p} className="field" type="tel" value={form.phone} onChange={set("phone")} placeholder="305 234 5678" />}</Field>
      <Field label="Street address" className="sm:col-span-2">{(p) => <input {...p} className="field" value={form.street} onChange={set("street")} placeholder="123 SW 8th St" />}</Field>
      <Field label="Apartment or unit">{(p) => <input {...p} className="field" value={form.unit} onChange={set("unit")} placeholder="Optional" />}</Field>
      <Field label="ZIP code" hint="Checked against the service area and the address database.">{(p) => <input {...p} className="field" inputMode="numeric" value={form.zip_code} onChange={set("zip_code")} placeholder="33130" />}</Field>
      <Field label="Service">
        {(p) => (
          <select {...p} className="field" value={form.service_code} onChange={set("service_code")}>
            <option value="">Choose…</option>
            {services.map((s) => <option key={s.code} value={s.code}>{s.name_en}</option>)}
          </select>
        )}
      </Field>
      <Field label="Customer language" hint="Used for the WhatsApp message and tracking page.">
        {(p) => (
          <select {...p} className="field" value={form.language} onChange={set("language")}>
            <option value="en">English</option>
            <option value="es">Spanish</option>
          </select>
        )}
      </Field>
      <Field label="What the customer said" className="sm:col-span-2">{(p) => <textarea {...p} className="field min-h-[90px]" value={form.description} onChange={set("description")} />}</Field>
      {!hideNotes && (
        <Field label="Notes for the technician" hint="Gate codes, parking, pets. The technician sees this." className="sm:col-span-2">
          {(p) => <textarea {...p} className="field min-h-[70px]" value={form.dispatcher_notes} onChange={set("dispatcher_notes")} />}
        </Field>
      )}
    </div>
  );
}

export default function NewJobModal({ open, onClose, onCreated }) {
  const [form, setForm] = useState(EMPTY);
  const [services, setServices] = useState([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setForm(EMPTY);
      setError("");
      api.getServices().then(setServices).catch((e) => setError(e.message));
    }
  }, [open]);

  async function submit(e) {
    e.preventDefault();
    if (!form.name.trim() || !form.phone.trim() || form.street.trim().length < 3 || !/^\d{5}/.test(form.zip_code.trim()) || !form.service_code) {
      setError("Fill in name, phone, street address, 5-digit ZIP and service.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      onCreated(await api.createJob(form));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} onClose={onClose} title="New phone job" wide>
      <form onSubmit={submit} className="space-y-5 p-5">
        <JobFields form={form} setForm={setForm} services={services} />
        <ErrorNote>{error}</ErrorNote>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
          <Button type="submit" disabled={busy}>{busy ? <Spinner /> : "Create job"}</Button>
        </div>
      </form>
    </Modal>
  );
}
