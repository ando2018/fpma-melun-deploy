const crypto = require('crypto');
const asyncRouter = require('../utils/asyncRouter');
const { getSetting, setSetting } = require('../utils/db');
const { requireTab } = require('../utils/auth');

// Onglet « Paramètres » de l'admin : réglages du site. Pour l'instant, les numéros de
// téléphone affichés dans le bas de page (libellé facultatif + numéro).
const router = asyncRouter();
const canEdit = requireTab('parametres');

const PHONES_SETTING = 'site-telephones';
const DEFAULT_PHONES = [{ id: 'tel-defaut', label: '', numero: '+33 (0) 6 85 37 69 36' }];
const MAX_PHONES = 10;

async function phones() {
  const list = await getSetting(PHONES_SETTING, null);
  return Array.isArray(list) ? list : DEFAULT_PHONES;
}

// Lien d'appel (tel:) : le « (0) » d'un numéro international n'est pas composé.
function telHref(numero) {
  const cleaned = String(numero).replace(/\(0\)/g, '').replace(/[^\d+]/g, '');
  return cleaned ? `tel:${cleaned}` : '';
}

function view(list) {
  return list.map(p => ({ ...p, href: telHref(p.numero) }));
}

function readPhone(body) {
  const label = String(body?.label || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const numero = String(body?.numero || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const digits = numero.replace(/\D/g, '');
  if (digits.length < 6 || !/^[+\d\s().\-]+$/.test(numero)) return { error: 'Numéro invalide : chiffres, espaces, + ( ) . - seulement.' };
  return { fields: { label, numero } };
}

// Adresse de l'Église : affichée dans le bas de page et dans « Nous trouver » (accueil).
// « carte » : texte cherché par Google Maps (carte et itinéraire) ; vide = l'adresse.
const ADDRESS_SETTING = 'site-adresse';
const DEFAULT_ADDRESS = { adresse: '69 Av. du Maréchal Foch, 77190 Dammarie-les-Lys France', carte: '' };

async function address() {
  const saved = await getSetting(ADDRESS_SETTING, null);
  return saved && saved.adresse ? { adresse: saved.adresse, carte: saved.carte || '' } : DEFAULT_ADDRESS;
}

// GET /api/parametres - public : réglages affichés sur le site.
router.get('/', async (req, res) => {
  res.json({ telephones: view(await phones()), ...(await address()) });
});

// PUT /api/parametres/adresse  { adresse, carte }
router.put('/adresse', canEdit, async (req, res) => {
  const adresse = String(req.body?.adresse || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const carte = String(req.body?.carte || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  if (adresse.length < 5) return res.status(400).json({ error: 'L’adresse est obligatoire.' });
  await setSetting(ADDRESS_SETTING, { adresse, carte, by: req.user.username, at: new Date().toISOString() });
  res.json({ telephones: view(await phones()), adresse, carte });
});

router.post('/telephones', canEdit, async (req, res) => {
  const { fields, error } = readPhone(req.body);
  if (error) return res.status(400).json({ error });
  const list = await phones();
  if (list.length >= MAX_PHONES) return res.status(400).json({ error: `${MAX_PHONES} numéros au maximum.` });
  const phone = { id: `tel-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`, ...fields };
  await setSetting(PHONES_SETTING, [...list, phone]);
  res.status(201).json({ telephones: view([...list, phone]) });
});

router.put('/telephones/:id', canEdit, async (req, res) => {
  const list = await phones();
  if (!list.some(p => p.id === req.params.id)) return res.status(404).json({ error: 'Numéro introuvable.' });
  const { fields, error } = readPhone(req.body);
  if (error) return res.status(400).json({ error });
  const next = list.map(p => (p.id === req.params.id ? { ...p, ...fields } : p));
  await setSetting(PHONES_SETTING, next);
  res.json({ telephones: view(next) });
});

// PUT /api/parametres/telephones-ordre  { ids: [...] }
router.put('/telephones-ordre', canEdit, async (req, res) => {
  const list = await phones();
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  if (ids.length !== list.length || ids.some(id => !list.some(p => p.id === id))) return res.status(400).json({ error: 'Liste incomplète : rechargez la page.' });
  const next = ids.map(id => list.find(p => p.id === id));
  await setSetting(PHONES_SETTING, next);
  res.json({ telephones: view(next) });
});

router.delete('/telephones/:id', canEdit, async (req, res) => {
  const list = await phones();
  if (!list.some(p => p.id === req.params.id)) return res.status(404).json({ error: 'Numéro introuvable.' });
  const next = list.filter(p => p.id !== req.params.id);
  await setSetting(PHONES_SETTING, next);
  res.json({ telephones: view(next) });
});

module.exports = router;
