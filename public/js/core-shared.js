// Общий слой: состояние приложения, сеть, интерфейсные мелочи, рост.
//
// Собирается в один файл (shared-bundle.js). И экран входа, и само приложение берут эти функции
// ОТСЮДА, поэтому у них одна копия состояния S и одно соединение с сервером. Если собрать каждый
// файл отдельно, получится два независимых «Нудиста» в одной вкладке — вход сработает, а чаты
// останутся пустыми.
export * from './core-lib.js';      // настоящий код ядра (файлы lib.js/store.js — переадресация)
export * from './core-store.js';
export * from './fun.js';
export * from './growth.js';
export * from './hints.js';
export { hashFromHistory } from './back.js';
export * from './back.js';
export * from './icons.js';
export * from './policy.js';      // экран согласия: нужен и форме входа, и каркасу
import './i18n.js';
import './fluent.js';
import './appnative.js';
