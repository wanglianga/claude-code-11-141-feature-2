import { useEffect, useRef } from 'react';
import { ProjectStore } from './state/store';
import { PathEngine } from './state/pathEngine';
import { LabelEngine } from './state/labelEngine';
import { BrowserMeasurementSource, MeasurementSource } from './geometry/labelMetrics';
import { useStore } from './state/useStore';
import Toolbar from './components/Toolbar';
import LeftPanel from './components/LeftPanel';
import RightPanel from './components/RightPanel';
import Canvas from './components/Canvas';
import StatusBar from './components/StatusBar';
import Toast from './components/Toast';

export default function App({
  store: injectedStore,
  measurement: injectedMeasurement,
}: {
  store?: ProjectStore;
  /** 测试可注入确定性字体测量；浏览器默认用真实 Canvas 度量 */
  measurement?: MeasurementSource;
} = {}) {
  const storeRef = useRef<ProjectStore | null>(null);
  if (!storeRef.current) storeRef.current = injectedStore ?? new ProjectStore();
  const store = useStore(storeRef.current);
  const engineRef = useRef<PathEngine | null>(null);
  const labelEngineRef = useRef<LabelEngine | null>(null);
  const measurementRef = useRef<MeasurementSource | null>(null);
  if (!measurementRef.current) {
    measurementRef.current = injectedMeasurement ?? new BrowserMeasurementSource();
  }
  const measurement = measurementRef.current;

  // 初始化 IndexedDB 工程，随后启动版本化路径引擎与标签排版引擎
  useEffect(() => {
    let cancelled = false;
    let engine: PathEngine | null = null;
    let labelEngine: LabelEngine | null = null;
    void store.init().then(() => {
      if (cancelled) return;
      engine = new PathEngine(store);
      engineRef.current = engine;
      engine.start();
      labelEngine = new LabelEngine(store, measurement, { maxMs: 1200, maxNodes: 400000 });
      labelEngineRef.current = labelEngine;
      labelEngine.start();
    });
    return () => {
      cancelled = true;
      engine?.dispose();
      labelEngine?.dispose();
      engineRef.current = null;
      labelEngineRef.current = null;
    };
  }, [store, measurement]);



  useEffect(() => {
    if (injectedMeasurement) return;
    return () => {
      measurement.dispose();
    };
  }, [injectedMeasurement, measurement]);

  // 文档修订后防抖自动保存（路径回填不改变 revision，不会触发保存循环）
  useEffect(() => {
    if (!store.loaded) return;
    const timer = setTimeout(() => {
      void store.saveNow();
    }, 800);
    return () => clearTimeout(timer);
  }, [store.revision, store.loaded, store]);

  // 全局快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing =
        !!target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable);
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) store.redo();
        else store.undo();
      } else if (mod && key === 'y') {
        e.preventDefault();
        store.redo();
      } else if (mod && key === 's') {
        e.preventDefault();
        void store.saveNow();
      } else if (!typing && (e.key === 'Delete' || e.key === 'Backspace')) {
        e.preventDefault();
        store.deleteSelection();
      } else if (!typing && e.key === 'Escape') {
        store.select(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [store]);

  return (
    <div className="app">
      <Toolbar store={store} cancelLabelSearch={() => labelEngineRef.current?.cancel()} />
      <div className="app-body">
        <LeftPanel store={store} />
        <main className="canvas-main">
          <Canvas store={store} />
          <StatusBar store={store} />
        </main>
        <RightPanel store={store} />
      </div>
      <Toast store={store} />
    </div>
  );
}
