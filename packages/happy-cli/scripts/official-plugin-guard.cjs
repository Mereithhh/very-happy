// A managed plugin lives exactly as long as its daemon, including abrupt exits.
if (!process.connected) process.exit(1);
process.once('disconnect', () => process.exit(0));
