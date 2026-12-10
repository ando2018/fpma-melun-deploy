const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const asyncRouter = require('../utils/asyncRouter');
const { optimizeUpload } = require('../utils/optimizeImage');
const { col, NO_ID, getSetting, setSetting } = require('../utils/db');
const { toAbsoluteUrl } = require('../utils/baseUrl');
const { requireTab } = require('../utils/auth');

// Page « Ny Birao sy ny Sampana » : profils (photo, nom, rôle) répartis en 5 sections
// (Mpitandrina, Birao, Ny Vaomiera, Diakona, Ny Sampana), gérés dans l'onglet « Ny Birao sy ny
// Sampana » de l'admin. Au premier lancement, les profils de l'ancien fichier du site sont
// repris (sans photo).
const router = asyncRouter();
const profils = () => col('profils');
const canEdit = requireTab('birao');

// « Diakona » : section à part entière, où apparaissent aussi les profils des autres sections
// cochés « diakona ».
const SECTIONS = ['Mpitandrina', 'Birao', 'Ny vaomiera', 'Diakona', 'Sampana'];
const SEED_SETTING = 'profils-seeded';
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
const UPLOAD_DIR = path.join(__dirname, '..', 'storage', 'profils');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const upload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, `profil-${Date.now()}-${crypto.randomBytes(3).toString('hex')}${path.extname(file.originalname).toLowerCase()}`)
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (!IMAGE_EXT.includes(path.extname(file.originalname).toLowerCase())) {
      return cb(new Error('Type de fichier non supporté (image uniquement)'));
    }
    cb(null, true);
  }
});

function newId() {
  return `profil-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
}

// Reprise unique des profils de l'ancien fichier du site.
let seeding = null;
function ensureSeeded() {
  if (!seeding) {
    seeding = (async () => {
      if (await getSetting(SEED_SETTING, null)) return;
      if ((await profils().countDocuments()) === 0) {
        const initial = require('../data/profils-initiaux.json');
        const now = new Date().toISOString();
        const order = {};
        const docs = initial.map((p, i) => ({
          id: `profil-initial-${String(i + 1).padStart(2, '0')}`,
          categorie: SECTIONS.includes(p.categorie) ? p.categorie : 'Sampana',
          nom: p.nom,
          role: p.role,
          groupe: p.groupe || '',
          photo: '',
          order: (order[p.categorie] = (order[p.categorie] || 0) + 1),
          createdAt: now,
          updatedAt: now
        }));
        if (docs.length) await profils().insertMany(docs);
      }
      await setSetting(SEED_SETTING, { at: new Date().toISOString() });
    })().catch(err => {
      seeding = null;
      throw err;
    });
  }
  return seeding;
}

function withPhoto(profil, req) {
  return { ...profil, photo: toAbsoluteUrl(req, profil.photo) };
}

function readFields(body, partial) {
  const fields = {};
  const errors = [];
  if (!partial || body.categorie !== undefined) {
    fields.categorie = String(body.categorie || '');
    if (!SECTIONS.includes(fields.categorie)) errors.push('Section inconnue.');
  }
  if (!partial || body.nom !== undefined) {
    fields.nom = String(body.nom || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (fields.nom.length < 2) errors.push('Le nom est obligatoire.');
  }
  if (!partial || body.role !== undefined) {
    fields.role = String(body.role || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!fields.role) errors.push('Le rôle est obligatoire.');
  }
  if (!partial || body.diakona !== undefined) fields.diakona = body.diakona === true;
  if (!partial || body.groupe !== undefined) fields.groupe = String(body.groupe || '').replace(/\s+/g, ' ').trim().slice(0, 120);
  if (!partial || body.photo !== undefined) {
    // Photo envoyée sur le site (/storage/profils/…) ou vide. L'URL absolue renvoyée par
    // l'API est ramenée au chemin relatif.
    const photo = String(body.photo || '').trim().replace(/^https?:\/\/[^/]+(?=\/storage\/profils\/)/i, '');
    if (photo && !/^\/storage\/profils\/[^/]+$/.test(photo)) errors.push('Photo invalide.');
    fields.photo = photo;
  }
  return { fields, errors };
}

// Supprime le fichier d'une photo qui n'est plus utilisée par aucun profil.
async function removePhotoFile(photo) {
  const file = (photo || '').match(/^\/storage\/profils\/([^/]+)$/);
  if (file && !(await profils().findOne({ photo }))) {
    fs.promises.unlink(path.join(UPLOAD_DIR, decodeURIComponent(file[1]))).catch(() => undefined);
  }
}

// GET /api/profils - public : tous les profils, triés par section puis par ordre.
router.get('/', async (req, res) => {
  await ensureSeeded();
  const list = await profils().find({}, NO_ID).sort({ order: 1, createdAt: 1 }).toArray();
  res.json(list.map(p => withPhoto(p, req)));
});

// GET /api/profils/paroissiens - noms des paroissiens (pour choisir le nom d'un profil).
// Seulement le nom, le prénom, le n° et la civilité : aucune autre donnée de la fiche.
router.get('/paroissiens', canEdit, async (req, res) => {
  const list = await col('clients')
    .find({ active: { $ne: false } }, { projection: { _id: 0, id: 1, nom: 1, prenom: 1, numero: 1, sexe: 1 } })
    .sort({ nom: 1, prenom: 1 })
    .toArray();
  res.json(list.map(c => ({ id: c.id, nom: c.nom || '', prenom: c.prenom || '', numero: c.numero || null, sexe: c.sexe || null })));
});

// POST /api/profils/upload-photo - envoie la photo (allégée) ; renvoie son adresse.
router.post('/upload-photo', canEdit, upload.single('file'), optimizeUpload, (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'Aucun fichier reçu.' });
  res.status(201).json({ url: `/storage/profils/${encodeURIComponent(req.file.filename)}` });
});

router.post('/', canEdit, async (req, res) => {
  await ensureSeeded();
  const { fields, errors } = readFields(req.body || {}, false);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  const last = await profils().find({ categorie: fields.categorie }).sort({ order: -1 }).limit(1).toArray();
  const now = new Date().toISOString();
  const profil = { id: newId(), ...fields, order: (last[0]?.order || 0) + 1, createdAt: now, updatedAt: now, createdBy: req.user.username };
  await profils().insertOne({ ...profil });
  res.status(201).json(withPhoto(profil, req));
});

router.put('/:id', canEdit, async (req, res) => {
  const current = await profils().findOne({ id: req.params.id }, NO_ID);
  if (!current) return res.status(404).json({ error: 'Profil introuvable.' });
  const { fields, errors } = readFields(req.body || {}, true);
  if (errors.length) return res.status(400).json({ error: errors.join(' ') });
  // Changement de section : le profil passe à la fin de la nouvelle section.
  if (fields.categorie && fields.categorie !== current.categorie) {
    const last = await profils().find({ categorie: fields.categorie }).sort({ order: -1 }).limit(1).toArray();
    fields.order = (last[0]?.order || 0) + 1;
  }
  const update = { ...fields, updatedAt: new Date().toISOString(), updatedBy: req.user.username };
  await profils().updateOne({ id: current.id }, { $set: update });
  if (fields.photo !== undefined && fields.photo !== current.photo) await removePhotoFile(current.photo);
  res.json(withPhoto({ ...current, ...update }, req));
});

// PUT /api/profils/ordre/:categorie  { ids: [...] } - nouvel ordre d'une section.
router.put('/ordre/:categorie', canEdit, async (req, res) => {
  const categorie = req.params.categorie;
  if (!SECTIONS.includes(categorie)) return res.status(400).json({ error: 'Section inconnue.' });
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : [];
  const inSection = await profils().find({ categorie }, { projection: { _id: 0, id: 1 } }).toArray();
  const known = new Set(inSection.map(p => p.id));
  if (ids.length !== known.size || ids.some(id => !known.has(id))) return res.status(400).json({ error: 'Liste incomplète : rechargez la page.' });
  await Promise.all(ids.map((id, i) => profils().updateOne({ id }, { $set: { order: i + 1 } })));
  res.json({ ok: true });
});

router.delete('/:id', canEdit, async (req, res) => {
  const current = await profils().findOne({ id: req.params.id }, NO_ID);
  if (!current) return res.status(404).json({ error: 'Profil introuvable.' });
  await profils().deleteOne({ id: current.id });
  await removePhotoFile(current.photo);
  res.status(204).end();
});

module.exports = router;
