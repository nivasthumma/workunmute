import { useEffect, useRef, useState, type FormEvent } from "react";
import { LockKeyhole, NotebookPen, RefreshCw } from "lucide-react";
import "./team-records.css";

type Member = { name: string; role: "worker" | "supervisor" };
type Access = { onUnauthorized: () => void };
type Handover = {
  id: number;
  sender: string;
  recipient: string;
  message: string;
  created_at: string;
  acknowledged_at: string | null;
};
type WageCorrection = {
  previous_amount_paise: number;
  amount_paise: number;
  reason: string;
  corrected_at: string;
};
type Wage = {
  id: number;
  work_date: string;
  amount_paise: number;
  note: string;
  created_at: string;
  corrections: WageCorrection[];
};

const rupees = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const timestamp = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

class RecordRequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

async function recordApi<T>(path: string, options: RequestInit) {
  const response = await fetch(`/api/${path}`, { ...options, cache: "no-store" });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    const explanation = typeof data?.detail === "string" ? data.detail : "The record could not be processed.";
    throw new RecordRequestError(response.status, explanation);
  }
  if (data === null) throw new Error("The server returned an unreadable response.");
  return data as T;
}

function reportError(error: unknown, onUnauthorized: () => void, setStatus: (message: string) => void) {
  if (error instanceof RecordRequestError && error.status === 401) onUnauthorized();
  else setStatus(error instanceof RecordRequestError ? error.message : "Connection interrupted. Try again.");
}

function useRecords<T>(path: string, memberName: string, onUnauthorized: () => void) {
  const [records, setRecords] = useState<T[]>();
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [status, setStatus] = useState("");
  const [saving, setSaving] = useState(false);
  const mutation = useRef<AbortController | null>(null);
  const request = useRef<{ value: string; id: string } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    recordApi<T[]>(path, {
      signal: controller.signal,
      headers: { "X-WorkUnmute-Member": encodeURIComponent(memberName) },
    })
      .then((data) => { if (!controller.signal.aborted) setRecords(data); })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) reportError(error, onUnauthorized, setStatus);
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [path, memberName, refresh, onUnauthorized]);

  useEffect(() => () => mutation.current?.abort(), []);

  function reload() {
    setStatus("");
    setLoading(true);
    setRefresh((attempt) => attempt + 1);
  }

  async function save(endpoint: string, method: string, data?: object) {
    if (mutation.current) return;
    const controller = new AbortController();
    mutation.current = controller;
    setSaving(true);
    setStatus("");
    try {
      let payload;
      if (data) {
        const value = JSON.stringify([endpoint, data]);
        if (request.current?.value !== value) request.current = { value, id: crypto.randomUUID() };
        payload = JSON.stringify({ ...data, request_id: request.current.id });
      }
      const headers = new Headers({ "X-WorkUnmute-Member": encodeURIComponent(memberName) });
      if (payload) headers.set("Content-Type", "application/json");
      const result = await recordApi<T>(endpoint, {
        method,
        signal: controller.signal,
        headers,
        body: payload,
      });
      if (controller.signal.aborted) return;
      request.current = null;
      return result;
    } catch (error) {
      if (!controller.signal.aborted) reportError(error, onUnauthorized, setStatus);
    } finally {
      mutation.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return { records, setRecords, loading, status, setStatus, saving, reload, save };
}

function withRecord<T extends { id: number }>(records: T[] | undefined, update: T) {
  return [update, ...(records ?? []).filter(({ id }) => id !== update.id)].sort((a, b) => b.id - a.id);
}

function DisplayTime({ value }: { value: string }) {
  const date = new Date(value);
  return <time dateTime={value}>{Number.isNaN(date.getTime()) ? value : timestamp.format(date)}</time>;
}

function Handovers({ member, onUnauthorized }: { member: Member } & Access) {
  const store = useRecords<Handover>("handovers", member.name, onUnauthorized);
  const people = useRecords<Member>("handovers/recipients", member.name, onUnauthorized);
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("");
  const waiting = store.loading || store.saving;
  const outstanding = store.records?.filter((record) =>
    record.recipient === member.name && !record.acknowledged_at
  ).length;

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!recipient || !message.trim()) return;
    const record = await store.save("handovers", "POST", { recipient, message: message.trim() });
    if (!record) return;
    store.setRecords((list) => withRecord(list, record));
    setMessage("");
    setRecipient("");
    store.setStatus("Handover sent.");
  }

  async function acknowledge(id: number) {
    const record = await store.save(`handovers/${id}/acknowledge`, "PUT");
    if (!record) return;
    store.setRecords((list) => withRecord(list, record));
    store.setStatus("Handover acknowledged.");
  }

  return <section id="handovers" tabIndex={-1} className="team-records-panel" aria-labelledby="handovers-title">
    <div className="team-record-heading">
      <h2 id="handovers-title"><NotebookPen aria-hidden="true" />Shift handovers</h2>
      <button type="button" disabled={waiting || people.loading} onClick={() => {
        store.reload();
        people.reload();
      }}><RefreshCw aria-hidden="true" />Refresh handovers</button>
    </div>
    {outstanding !== undefined && <p className={outstanding > 0 ? "handover-attention" : undefined}>{outstanding > 0
      ? `${outstanding} incoming ${outstanding === 1 ? "handover" : "handovers"} awaiting acknowledgment.`
      : "No handovers awaiting acknowledgment."}</p>}
    <form className="team-record-form" onSubmit={(event) => void send(event)}>
      <label>Handover recipient
        <select value={recipient} onChange={(event) => setRecipient(event.target.value)}
          disabled={people.loading || store.saving} required>
          <option value="">Choose a teammate</option>
          {people.records?.map((person) => <option key={person.name} value={person.name}>{person.name}</option>)}
        </select>
      </label>
      {people.records?.length === 0 && <p>No teammates available for handovers.</p>}
      {people.status && <p role="status">{people.status}</p>}
      <label>Handover message
        <textarea maxLength={600} value={message} disabled={store.saving}
          onChange={(event) => setMessage(event.target.value)} required />
      </label>
      <div><button className="primary" disabled={waiting || !recipient || !message.trim()}>Send handover</button></div>
    </form>
    <p role="status" className="team-record-status">{store.loading ? "Loading handovers…" : store.status}</p>
    {store.records?.length === 0 && <p className="empty">No handovers yet.</p>}
    <ul className="team-record-list">{store.records?.map((record) => {
      const received = record.recipient === member.name;
      return <li key={record.id} className="team-record-item">
        <div className="team-record-heading">
          <strong>{received ? `From ${record.sender}` : `To ${record.recipient}`}</strong>
          <small><DisplayTime value={record.created_at} /></small>
        </div>
        <p className="team-record-text">{record.message}</p>
        <div className="team-record-actions">
          {record.acknowledged_at
            ? <small>Acknowledged <DisplayTime value={record.acknowledged_at} /></small>
            : received
              ? <button type="button" disabled={waiting} onClick={() => void acknowledge(record.id)}>Acknowledge handover</button>
              : <small>Awaiting acknowledgement</small>}
        </div>
      </li>;
    })}</ul>
  </section>;
}

function parseAmount(value: string) {
  const match = /^(\d{1,8})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const amount = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return amount >= 1 && amount <= 1_000_000_000 ? amount : null;
}

function WageAmount({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return <label>{label}
    <input inputMode="decimal" placeholder="500.00" maxLength={11} value={value}
      onChange={(event) => onChange(event.target.value)} required />
  </label>;
}

function Wages({ member, onUnauthorized }: { member: Member } & Access) {
  const store = useRecords<Wage>("wages", member.name, onUnauthorized);
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [correction, setCorrection] = useState<{ id: number; amount: string; reason: string }>();
  const correctionField = useRef<HTMLInputElement>(null);
  const waiting = store.loading || store.saving;
  const correctionId = correction?.id;

  useEffect(() => {
    if (correctionId !== undefined) correctionField.current?.focus();
  }, [correctionId]);

  async function create(event: FormEvent) {
    event.preventDefault();
    const parsed = parseAmount(amount);
    if (parsed === null) {
      store.setStatus("Enter an amount from ₹0.01 to ₹1,00,00,000 with up to two decimal places.");
      return;
    }
    const record = await store.save("wages", "POST", { work_date: date, amount_paise: parsed, note: note.trim() });
    if (!record) return;
    store.setRecords((list) => withRecord(list, record));
    setDate("");
    setAmount("");
    setNote("");
    store.setStatus("Private wage entry saved.");
  }

  async function correct(event: FormEvent) {
    event.preventDefault();
    if (!correction) return;
    const parsed = parseAmount(correction.amount);
    if (parsed === null || !correction.reason.trim()) {
      store.setStatus("Enter a valid corrected amount and a reason.");
      return;
    }
    const record = await store.save(`wages/${correction.id}/corrections`, "POST", {
      amount_paise: parsed, reason: correction.reason.trim(),
    });
    if (!record) return;
    store.setRecords((list) => withRecord(list, record));
    setCorrection(undefined);
    store.setStatus("Correction saved in your wage history.");
  }

  return <section id="wages" tabIndex={-1} className="team-records-panel" aria-labelledby="wages-title">
    <div className="team-record-heading">
      <h2 id="wages-title"><LockKeyhole aria-hidden="true" />Private wage log</h2>
      <button type="button" disabled={waiting} onClick={store.reload}><RefreshCw aria-hidden="true" />Refresh wage log</button>
    </div>
    <p>Record your wages and keep a history of changes. Only your worker account can view this log in WorkUnmute.</p>
    <form className="team-record-form" onSubmit={(event) => void create(event)}>
      <fieldset className="team-record-form-controls" disabled={store.saving}>
        <div className="team-record-fields">
          <label>Work date
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} required />
          </label>
          <WageAmount label="Amount (₹)" value={amount} onChange={setAmount} />
        </div>
        <label>Wage note (optional)
          <input maxLength={300} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        <div><button className="primary" disabled={waiting}>Save wage entry</button></div>
      </fieldset>
    </form>
    <p role="status" className="team-record-status">{store.loading ? "Loading wages…" : store.status}</p>
    {store.records?.length === 0 && <p className="empty">No wage entries yet.</p>}
    <ul className="team-record-list">{store.records?.map((record) => <li key={record.id} className="team-record-item">
      <div className="team-record-heading">
        <strong>{rupees.format(record.amount_paise / 100)}</strong>
        <small><time dateTime={record.work_date}>{record.work_date}</time></small>
      </div>
      {record.note && <p className="team-record-text">{record.note}</p>}
      {record.corrections.length > 0 && <details>
        <summary>Correction history ({record.corrections.length})</summary>
        <ol>{record.corrections.map((change, index) => <li key={index}>
          <strong>{rupees.format(change.previous_amount_paise / 100)} → {rupees.format(change.amount_paise / 100)}</strong>
          <p className="team-record-text">{change.reason}</p>
          <small><DisplayTime value={change.corrected_at} /></small>
        </li>)}</ol>
      </details>}
      {correction?.id === record.id
        ? <form className="team-record-form" onSubmit={(event) => void correct(event)}>
          <fieldset className="team-record-form-controls" disabled={store.saving}>
            <label>Corrected amount (₹)
              <input ref={correctionField} inputMode="decimal" maxLength={11} value={correction.amount}
                onChange={(event) => setCorrection({ ...correction, amount: event.target.value })} required />
            </label>
            <label>Reason for correction
              <textarea value={correction.reason} maxLength={300}
                onChange={(event) => setCorrection({ ...correction, reason: event.target.value })} required />
            </label>
            <div className="buttons">
              <button type="submit" className="primary" disabled={waiting}>Save correction</button>
              <button type="button" onClick={() => setCorrection(undefined)}>Cancel correction</button>
            </div>
          </fieldset>
        </form>
        : <div className="team-record-actions"><button type="button" disabled={waiting || !!correction}
          onClick={() => setCorrection({ id: record.id, amount: (record.amount_paise / 100).toFixed(2), reason: "" })}>Correct amount</button></div>}
    </li>)}</ul>
  </section>;
}

export default function TeamRecords({ member, view, onUnauthorized }: { member: Member; view: string } & Access) {
  return <div className="team-records" hidden={view !== "handovers" && view !== "wages"}>
    <Handovers member={member} onUnauthorized={onUnauthorized} />
    {member.role === "worker" && <Wages member={member} onUnauthorized={onUnauthorized} />}
  </div>;
}
