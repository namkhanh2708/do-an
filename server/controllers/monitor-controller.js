function isMonitorUrlError(error) {
  return error.message?.includes('URL') ||
    error.message?.includes('địa chỉ') ||
    error.message?.includes('Tên miền');
}

export function createMonitorController(monitorService) {
  return {
    async list(req, res, next) {
      try {
        res.json(await monitorService.list(req.user));
      } catch (error) {
        next(error);
      }
    },

    async create(req, res, next) {
      try {
        const monitor = await monitorService.create(req.user, req.body);
        res.status(201).json(monitor);
        monitorService.scheduleInitialCheck(monitor.id);
      } catch (error) {
        if (isMonitorUrlError(error)) return res.status(400).json({ error: error.message });
        next(error);
      }
    },

    async update(req, res, next) {
      try {
        const result = await monitorService.update(req.params.id, req.body);
        if (!result) return res.status(404).json({ error: 'Không tìm thấy website.' });
        res.json(result.monitor);
        result.afterResponse();
      } catch (error) {
        if (isMonitorUrlError(error)) return res.status(400).json({ error: error.message });
        next(error);
      }
    },

    async remove(req, res, next) {
      try {
        if (!await monitorService.delete(req.params.id)) {
          return res.status(404).json({ error: 'Không tìm thấy website.' });
        }
        res.status(204).end();
      } catch (error) {
        next(error);
      }
    },

    async check(req, res, next) {
      try {
        res.json(await monitorService.check(req.params.id));
      } catch (error) {
        next(error);
      }
    },

    async checks(req, res, next) {
      try {
        const checks = await monitorService.checks(req.user, req.params.id, req.query.range);
        if (!checks) return res.status(404).json({ error: 'Không tìm thấy website.' });
        res.json(checks);
      } catch (error) {
        next(error);
      }
    },

    async incidents(req, res, next) {
      try {
        const incidents = await monitorService.incidents(req.user, req.query);
        if (!incidents) return res.status(404).json({ error: 'Không tìm thấy website.' });
        res.json(incidents);
      } catch (error) {
        next(error);
      }
    },

    async reports(req, res, next) {
      try {
        const report = await monitorService.reports(req.user, req.query);
        if (!report) return res.status(404).json({ error: 'Không tìm thấy website.' });
        res.json(report);
      } catch (error) {
        next(error);
      }
    },
  };
}
