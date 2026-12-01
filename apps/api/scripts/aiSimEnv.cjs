// Preload after crmDevEnv for `npm run ai:simulate`: its own API port, so the usual local API on 4000 can keep running.
if (process.env.AI_SIM_PORT) process.env.PORT = process.env.AI_SIM_PORT;
