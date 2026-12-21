try {
  process.loadEnvFile?.('.env');
} catch {
  /* no .env — rely on the real environment */
}

const { runMongoBackup } = await import('./mongoBackup.js');

try {
  const result = await runMongoBackup();
  console.log(`Backup written: ${result.file} (${(result.bytes / 1024 / 1024).toFixed(2)} MB)`);
  if (result.cloudinaryPublicId) console.log(`Uploaded to Cloudinary: ${result.cloudinaryPublicId}`);
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
}
