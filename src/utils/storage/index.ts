export * from '../../shared/types/storage';

// Only export client functions in a client context
export {
  saveItem,
  saveSettingsChange,
  loadItem,
  clearItem,
  useLocalStorage,
  StorageSaveError,
} from './frontend';
