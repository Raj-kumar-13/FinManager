// CLI: `npm run seed` — loads demo data into an empty database.
import { seedDemo } from "./services/seed.js";
import { takeSnapshot } from "./services/snapshots.js";

seedDemo();
takeSnapshot();
console.log("Demo data loaded.");
