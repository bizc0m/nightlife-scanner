import { FormEvent, useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import axios from 'axios'
import './Scout.css'

type Venue = { id: string; name: string; address: string; meters?: number; city?: string }
export const authOptions = () => ({ headers: { Authorization: 'Bearer ' + localStorage.getItem('token') } })

export default function Scout({ role }: { role?: string }) {
  const navigate = useNavigate()
  const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null)
  const [nearby, setNearby] = useState<Venue[]>([])
  const [pending, setPending] = useState<Venue[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [manual, setManual] = useState(false)
  const operator = role === 'validator' || role === 'admin'

  useEffect(() => {
    if (operator) axios.get('/api/scout/pending', authOptions()).then(r => setPending(r.data))
      .catch(() => setError('La liste des lieux à valider est indisponible.'))
  }, [operator])

  function scan() {
    setError('')
    if (!navigator.geolocation) { setError('Localisation indisponible. Tu peux saisir les coordonnées.'); return }
    setBusy(true)
    setCoords(null)
    setNearby([])
    navigator.geolocation.getCurrentPosition(async ({ coords }) => {
      try {
        const r = await axios.get('/api/scout/nearby', { params: { lat: coords.latitude, lon: coords.longitude } })
        setCoords({ latitude: coords.latitude, longitude: coords.longitude })
        setNearby(r.data)
      } catch { setError('Recherche indisponible. Réessaie dans un instant.') }
      finally { setBusy(false) }
    }, () => { setError('Position inaccessible. Tu peux saisir les coordonnées.'); setBusy(false) },
    { enableHighAccuracy: true, timeout: 10000 })
  }

  async function propose(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = Object.fromEntries(new FormData(event.currentTarget))
    const position = coords ?? { latitude: Number(fields.latitude), longitude: Number(fields.longitude) }
    setBusy(true); setError('')
    try {
      const result = await axios.post('/api/scout/venues', { ...fields, ...position }, authOptions())
      navigate('/establishment/' + result.data.id)
    } catch { setError('Enregistrement impossible. Vérifie ta connexion et les champs.') }
    finally { setBusy(false) }
  }

  return <main className="scout-page" lang="fr">
    <Link to="/">Carte des lieux</Link>
    <h1>Scanner un lieu</h1>
    <p>Ouvre le QR du lieu avec ton appareil photo ou cherche les fiches à moins de 300 m.</p>
    <button className="primary" onClick={scan} disabled={busy}>{busy ? 'En cours…' : 'Chercher autour de moi'}</button>
    {coords && <section aria-live="polite">
      <h2>{nearby.length ? 'Lieux à proximité' : 'Aucun lieu à proximité'}</h2>
      {nearby.map(v => <Link className="scout-venue" key={v.id} to={'/establishment/' + v.id}>
        <strong>{v.name}</strong><span>{v.address} · {Math.round(v.meters!)} m</span></Link>)}
    </section>}
    {error && <p role="alert">{error}</p>}
    {role ? <>
      <button className="secondary" onClick={() => setManual(!manual)} aria-expanded={manual}>Proposer un lieu</button>
      {manual && <form onSubmit={propose}>
        {([['name','Nom du lieu'],['address','Adresse'],['city','Ville'],['country','Pays']] as const).map(([name,label]) =>
          <label key={name}>{label}<input name={name} required maxLength={name === 'country' ? 100 : 250}/></label>)}
        {coords ? <small>Position du scan · {coords.latitude.toFixed(5)}, {coords.longitude.toFixed(5)}</small>
          : <div className="scout-coordinates">{['latitude','longitude'].map((name,i) =>
            <label key={name}>{i ? 'Longitude' : 'Latitude'}<input type="number" name={name} step="any" required
              min={i ? -180 : -90} max={i ? 180 : 90}/></label>)}</div>}
        <button className="primary" disabled={busy}>Soumettre au validateur</button>
      </form>}
    </> : <Link to="/login" state={{ from: '/scout' }}>Se connecter pour proposer un lieu</Link>}
    {operator && <section><h2>Lieux à valider</h2>{pending.length === 0 && <p>Aucune fiche en attente.</p>}
      {pending.map(v => <Link className="scout-venue" key={v.id} to={'/establishment/' + v.id}>
        <strong>{v.name}</strong><span>{v.address} · {v.city}</span></Link>)}</section>}
  </main>
}
