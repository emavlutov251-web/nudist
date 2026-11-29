// Общий слой: состояние приложения, сеть, интерфейсные мелочи, рост.
//
// Собирается в один файл (shared-bundle.js). И экран входа, и само приложение берут эти функции
// ОТСЮДА, поэтому у них одна копия состояния S и одно соединение с сервером. Если собрать каждый
// файл отдельно, получится два независимых «Нудиста» в одной вкладке — вход сработает, а чаты
// останутся пустыми.
export * from './lib.js';
export * from './store.js';
export * from './fun.js';
export * from './growth.js';
export * from './hints.js';
export { hashFromHistory } from './back.js';
export * from './back.js';
export * from './icons.js';
import './i18n.js';
import './fluent.js';
import './appnative.js';
