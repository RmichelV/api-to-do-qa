// Thin HTTP adapter for PLAN F7 (Admin list + CSVs): parse the query,
// delegate to qaExportService, serialize. The role guards run in the router.
function sendCsv(res, { filename, body }) {
  res.set({
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
  });
  res.send(body);
}

export function createQaExportController({ service, purgeService }) {
  return {
    // F8 / D40: the Admin's manual deletion of a finished month.
    async purgeMonth(req, res) {
      res.json(
        await purgeService.purgeMonth({
          month: req.query.month,
          confirm: req.body?.confirm,
          adminId: req.user?.id ?? null,
        })
      );
    },

    async adminList(req, res) {
      res.json(await service.adminList({ month: req.query.month, taskId: req.query.taskId }));
    },

    async adminCsv(req, res) {
      sendCsv(res, await service.adminCsv({ month: req.query.month }));
    },

    async shadowCsv(req, res) {
      sendCsv(
        res,
        await service.shadowCsv({
          reviewerId: req.user?.id ?? null,
          from: req.query.from,
          to: req.query.to,
        })
      );
    },
  };
}
