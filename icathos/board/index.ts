// The Task board's public entry: the stylesheet plus the mount point. Node tests import the modules
// directly (they don't load CSS).
import './board.css';

export { mountBoard, type Board, type BoardOptions } from './board.js';
