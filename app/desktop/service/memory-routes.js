import express from 'express';
import { MEMORY_BACKUP_BYTES } from './memory.js';

// Mount after the desktop session check, but before its general-purpose large JSON parser.
export function registerMemoryRoutes(app, { memory, resolveAccount }) {
  const router = express.Router();
  router.use((_req,res,next) => { res.set('Cache-Control','no-store'); next(); });
  router.use(express.json({ limit: MEMORY_BACKUP_BYTES + 4096 }));
  async function action(req,res,operation) {
    const account = await resolveAccount();
    // The platform authentication lease is checked again immediately before the synchronous transaction.
    res.json(memory[operation](account?.isCurrent() ? account : null,req.body));
  }
  router.get('/',(req,res)=>action(req,res,'list'));
  router.post('/create',(req,res)=>action(req,res,'create'));
  router.post('/delete',(req,res)=>action(req,res,'remove'));
  router.post('/reset',(req,res)=>action(req,res,'reset'));
  router.post('/backup',(req,res)=>action(req,res,'export'));
  router.post('/restore-preview',(req,res)=>action(req,res,'preview'));
  router.post('/restore',(req,res)=>action(req,res,'restore'));
  app.use('/api/desktop/memory',router);
}
