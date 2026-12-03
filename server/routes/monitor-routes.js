import express from 'express';

export function createMonitorRoutes({ auth, controller }) {
  const router = express.Router();

  router.get('/monitors', controller.list);
  router.post('/monitors', auth.requireAdmin, controller.create);
  router.patch('/monitors/:id', auth.requireAdmin, controller.update);
  router.delete('/monitors/:id', auth.requireAdmin, controller.remove);
  router.post('/monitors/:id/check', auth.requireAdmin, controller.check);
  router.get('/monitors/:id/checks', controller.checks);
  router.get('/incidents', controller.incidents);
  router.get('/reports', controller.reports);

  return router;
}
