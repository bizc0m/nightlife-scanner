import { useEffect, useState, useCallback } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import axios from 'axios'
import { authOptions } from './Scout'

export default function VenueDuty({ id, role, onValidated }: {
  id: string; role?: string; onValidated: () => void
}) {
  const [until, setUntil] = useState<string | null>(null)
  const [known, setKnown] = useState(false)
  const [assigned, setAssigned] = useState(false)
  const [username, setUsername] = useState('')
  const [minutes, setMinutes] = useState(120)
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const r = await axios.get('/api/scout/' + id + '/duty', { signal })
      if (!signal?.aborted) { setUntil(r.data.until); setKnown(true) }
    } catch { if (!signal?.aborted) { setUntil(null); setKnown(false) } }
    if (role) {
      try {
        const r = await axios.get('/api/scout/' + id + '/assignment', { ...authOptions(), signal })
        if (!signal?.aborted) setAssigned(r.data.assigned)
      } catch { if (!signal?.aborted) setAssigned(false) }
    } else setAssigned(false)
  }, [id, role])
  useEffect(() => {
    const c = new AbortController()
    const check = () => { void refresh(c.signal) }
    check()
    const timer = window.setInterval(check, 15000)
    window.addEventListener('focus', check)
    return () => { c.abort(); clearInterval(timer); window.removeEventListener('focus', check) }
  }, [refresh])
  useEffect(() => {
    if (!until) return
    const t = window.setTimeout(() => setUntil(null), Math.max(0, Date.parse(until) - Date.now()))
    return () => clearTimeout(t)
  }, [until])

  async function update(action: 'assignment' | 'duty', duration = minutes) {
    setBusy(true); setMessage('')
    try {
      const r = await axios.put('/api/scout/' + id + '/' + action,
        action === 'assignment' ? { username } : { minutes: duration }, authOptions())
      if (action === 'assignment') { onValidated(); setMessage('Fiche validée et responsable désigné.') }
      else { setUntil(r.data.until); setKnown(true) }
      await refresh()
    } catch (e) {
      setMessage(axios.isAxiosError(e) && typeof e.response?.data?.error === 'string'
        ? e.response.data.error : 'Modification impossible. Vérifie tes droits ou réessaie.')
    } finally { setBusy(false) }
  }

  return <section className="action-card scout-duty" lang="fr">
    <h3>Entraide sur place</h3>
    <p aria-live="polite"><strong>{!known ? 'Disponibilité inconnue' : until
      ? 'Point d’aide actif ce soir' : 'Aucune permanence confirmée'}</strong>
      {until && <><br/>Jusqu’à {new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</>}
    </p>
    {assigned && <div className="scout-duty-form">
      <label>Durée de ma permanence<select value={minutes} onChange={e => setMinutes(Number(e.target.value))}>
        {[30,60,120,240,480].map(n => <option key={n} value={n}>{n < 60 ? n + ' min' : n/60 + ' h'}</option>)}
      </select></label>
      <button className="primary" disabled={busy} onClick={() => update('duty')}>Je suis sur place et disponible</button>
      {until && <button className="secondary" disabled={busy} onClick={() => update('duty',0)}>Terminer ma permanence</button>}
    </div>}
    {(role === 'validator' || role === 'admin') && <details><summary>Validation du lieu</summary>
      <form onSubmit={e => { e.preventDefault(); void update('assignment') }}>
        <label>Pseudo du responsable sur place<input required value={username} onChange={e => setUsername(e.target.value)}/></label>
        <button className="secondary" disabled={busy}>Valider et désigner</button>
      </form></details>}
    {message && <p role="status">{message}</p>}
    <details><summary>QR de cette fiche</summary><QRCodeSVG size={145} marginSize={4}
      value={window.location.origin + '/establishment/' + id} title="Ouvrir cette fiche de lieu"/></details>
  </section>
}
