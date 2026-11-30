/**
 * @file Связывает запущенный Vite с конкретной темой Local и удаляет метку при остановке.
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * @param {string} themeDirectory Каталог PHP-темы относительно корня проекта.
 * @returns {import('vite').Plugin} Плагин локального режима WordPress.
 */
export function wordpressDev(themeDirectory = '.') {
	return {
		name: 'wordpress-local-dev',
		apply: 'serve',
		configureServer(server) {
			const token = randomUUID();
			const marker = resolve(server.config.root, themeDirectory, '.vite-dev.json');
			const cleanup = () => {
				if (existsSync(marker) && JSON.parse(readFileSync(marker, 'utf8')).token === token) {
					unlinkSync(marker);
				}
			};
			server.middlewares.use('/@wp-theme-check', (_request, response) => {
				response.setHeader('Content-Type', 'text/plain');
				response.end(token);
			});
			server.httpServer.once('listening', () => {
				const { port } = server.httpServer.address();
				const origin = `http://127.0.0.1:${port}`;
				// Vite может выбрать другой порт: ссылки на ресурсы и метка должны совпадать.
				server.config.server.origin = origin;
				writeFileSync(marker, JSON.stringify({ url: origin, token }));
			});
			const stop = () => {
				cleanup();
				void server.close().finally(() => process.exit(0));
			};
			server.httpServer.once('close', () => {
				cleanup();
				process.off('SIGINT', stop);
				process.off('SIGTERM', stop);
				process.off('exit', cleanup);
			});
			process.once('SIGINT', stop);
			process.once('SIGTERM', stop);
			process.once('exit', cleanup);
		},
	};
}
