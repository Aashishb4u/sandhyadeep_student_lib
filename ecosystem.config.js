module.exports = {
  apps: [{
    name: 'sandhyadeep-courses',
    script: 'server.js',
    cwd: __dirname,
    instances: 1,            // sessions and login throttle are in memory: keep one process
    autorestart: true,
    max_memory_restart: '300M',
    env: { PORT: 9191, HOST: '127.0.0.1' },
  }],
};
