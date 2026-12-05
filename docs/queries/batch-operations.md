<p align="center">
  <img src="../../assets/logo.svg" alt="Duraxis" width="320">
</p>

<p align="center"><strong>Your application. Your storage. Your database.</strong></p>

# Batch operations

Native mutation methods separate candidate selection, locking/revalidation, changes and referential effects. maxAffectedRows is an invocation safety limit. returning: "ids" avoids retaining mapped entities; returning: "entities" returns protected pre-delete or post-update values. Atomic execution provides one transaction. Chunked repository mode commits independently in order; later failure leaves previous chunks committed and duplicates across chunks apply again. Core transactions accept atomic mode only. Keep chunk size within pending-write and working-memory limits, and use idempotent job checkpoints for application-level restartability.
