import { createContext, useContext } from 'react';
import { api } from './api.js';
import { PRIORITY_LABEL, STATUS_LABEL, TYPE_LABEL, useData } from './ui.jsx';

const DEFAULT_META = {
  types: Object.keys(TYPE_LABEL),
  labels: { task_type: TYPE_LABEL, priority: PRIORITY_LABEL, task_status: STATUS_LABEL },
  departments: [],
};

const DirectoryContext = createContext(DEFAULT_META);

export function DirectoryProvider({ children }) {
  const { data } = useData(() => api.get('/api/meta'), []);
  return <DirectoryContext.Provider value={data?.labels ? data : DEFAULT_META}>{children}</DirectoryContext.Provider>;
}

export const useDirectories = () => useContext(DirectoryContext);
