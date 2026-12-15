export const names = {
  "contracts": "@akariworks/reserve-contracts",
  "engine": "@akariworks/reserve",
  "sdk": "@akariworks/reserve-sdk",
  "postgres": "@akariworks/reserve-postgres",
  "testing": "@akariworks/reserve-testing",
  "plugin-booking-window": "@akariworks/reserve-booking-window",
  "plugin-webhooks": "@akariworks/reserve-webhooks",
  "calendar": "@akariworks/reserve-calendar",
  "recurrence": "@akariworks/reserve-recurrence",
  "waitlist": "@akariworks/reserve-waitlist",
  "payload": "@akariworks/reserve-payload"
}
export const archiveName = pkg => pkg.name.slice(1).replace('/', '-') + '-' + pkg.version + '.tgz'
