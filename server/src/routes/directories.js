import { Router } from 'express';
import { listDirectories, saveDirectoryEntry } from '../services/directories.js';
import { toInt, wrap } from '../util.js';

export default function directoryRoutes({ db }, { authenticate, requireRole }) {
  const r = Router();
  r.use(authenticate, requireRole('admin'));
  r.get('/', wrap(async (req, res) => res.json(await listDirectories(db))));
  r.post('/:kind', wrap(async (req, res) => {
    const result = await saveDirectoryEntry(db, req.params.kind, null, req.body);
    res.status(201).json(result);
  }));
  r.patch('/:kind/:id', wrap(async (req, res) => {
    res.json(await saveDirectoryEntry(db, req.params.kind, toInt(req.params.id, 'идентификатор'), req.body));
  }));
  return r;
}
