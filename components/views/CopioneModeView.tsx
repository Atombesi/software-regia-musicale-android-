import React, { useState, useRef, useEffect } from 'react';
import { ChevronLeft, X, Minimize2, Maximize2, FileText, Upload } from 'lucide-react';
import mammoth from 'mammoth';
import PersonalNoteView from './PersonalNoteView';

export default function CopioneModeView({ onClose }: { onClose: () => void }) {
  const [content, setContent] = useState<string>('');
  const [isMinimized, setIsMinimized] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  
  // Draggable & Resizable state
  const [pos, setPos] = useState({ x: 20, y: 80 });
  const [size, setSize] = useState({ width: Math.min(350, window.innerWidth * 0.5), height: 400 });
  const [prevBounds, setPrevBounds] = useState({ x: 20, y: 80, width: 350, height: 400 });

  const dragRef = useRef<{ startX: number, startY: number, initialX: number, initialY: number } | null>(null);
  const resizeRef = useRef<{ startX: number, startY: number, initialW: number, initialH: number } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const arrayBuffer = await file.arrayBuffer();
      const result = await mammoth.convertToHtml({ arrayBuffer });
      setContent(result.value);
    } catch (error) {
      console.error(error);
      setContent('<p class="text-rose-400">Errore nel caricamento del file DOCX. Assicurati che sia un formato valido.</p>');
    }
  };

  const handleDragDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isMaximized) return; // Prevent drag if maximized
    e.currentTarget.setPointerCapture(e.pointerId);
    dragRef.current = { startX: e.clientX, startY: e.clientY, initialX: pos.x, initialY: pos.y };
  };

  const handleDragMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return;
    const dx = e.clientX - dragRef.current.startX;
    const dy = e.clientY - dragRef.current.startY;
    setPos({
      x: dragRef.current.initialX + dx,
      // prevent extending over the bottom section (e.g. 150px reserved for live controls)
      y: Math.min(window.innerHeight - 150 - (isMinimized ? 50 : size.height), Math.max(0, dragRef.current.initialY + dy))
    });
  };

  const handleDragUp = (e: React.PointerEvent<HTMLDivElement>) => {
    dragRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const handleResizeDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    resizeRef.current = { startX: e.clientX, startY: e.clientY, initialW: size.width, initialH: size.height };
  };

  const handleResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!resizeRef.current) return;
    const dx = e.clientX - resizeRef.current.startX;
    const dy = e.clientY - resizeRef.current.startY;
    setSize({
      width: Math.max(200, resizeRef.current.initialW + dx),
      height: Math.max(150, Math.min(window.innerHeight - pos.y - 150, resizeRef.current.initialH + dy)) // preserve bottom space
    });
  };

  const handleResizeUp = (e: React.PointerEvent<HTMLDivElement>) => {
    resizeRef.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  };

  const toggleMaximize = () => {
    if (isMaximized) {
      setIsMaximized(false);
      setPos({ x: prevBounds.x, y: prevBounds.y });
      setSize({ width: prevBounds.width, height: prevBounds.height });
    } else {
      setPrevBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height });
      setIsMaximized(true);
      setPos({ x: 0, y: 0 });
      // Max 50% width come richiesto
      const maxW = window.innerWidth * 0.5;
      setSize({ width: maxW, height: window.innerHeight - 150 }); // preserve bottom space
    }
  };

  const toggleMinimize = () => {
    if (isMinimized) {
      setIsMinimized(false);
      setPos({ x: prevBounds.x, y: prevBounds.y });
      setSize({ width: prevBounds.width, height: prevBounds.height });
    } else {
      setPrevBounds({ x: pos.x, y: pos.y, width: size.width, height: size.height });
      setIsMaximized(false); // Can't be maximized and minimized
      setIsMinimized(true);
      setPos({ x: 10, y: 10 });
      setSize({ width: 250, height: 40 });
    }
  };

  return (
    <div className="absolute inset-0 bg-slate-950 z-40 flex font-sans" ref={containerRef}>
      
      {/* Dietro, o a destra della finestra Copione, mettiamo le Note Personali */}
      <div className="flex-1 w-full h-full relative" style={{ zIndex: 10 }}>
         {/* Renderizza Note Personali che si adattano allo spazio */}
         <PersonalNoteView onClose={onClose} asSidebar={true} />
      </div>

      {/* Finestra Fluttuante Copione */}
      <div 
        className="absolute bg-slate-900 border border-slate-700/50 rounded-xl shadow-2xl flex flex-col overflow-hidden transition-all duration-100 ring-1 ring-white/10"
        style={{
          left: pos.x,
          top: pos.y,
          width: size.width,
          height: isMinimized ? 40 : size.height,
          zIndex: 50
        }}
      >
        {/* Header (Draggable) */}
        <div 
          className="h-10 bg-slate-800 border-b border-slate-700 flex items-center justify-between px-3 cursor-move shrink-0"
          onPointerDown={handleDragDown}
          onPointerMove={handleDragMove}
          onPointerUp={handleDragUp}
          onPointerCancel={handleDragUp}
        >
          <div className="flex items-center gap-2 text-slate-300 font-semibold text-sm pointer-events-none">
            <FileText size={16} className="text-blue-400" /> <span className="pointer-events-none">Copione</span>
          </div>
          <div className="flex items-center gap-1">
            <button onClick={toggleMinimize} className="p-1 hover:bg-slate-700 rounded text-slate-400 hover:text-white pointer-events-auto">
              <Minimize2 size={14} />
            </button>
            <button onClick={toggleMaximize} className="p-1 hover:bg-slate-700 rounded text-slate-400 hover:text-white pointer-events-auto" disabled={isMinimized}>
              <Maximize2 size={14} />
            </button>
          </div>
        </div>

        {/* Content */}
        {!isMinimized && (
          <div className="flex-1 overflow-y-auto p-4 bg-slate-100 flex flex-col">
            {!content ? (
              <div className="flex flex-col items-center justify-center h-full text-slate-500 gap-4">
                <FileText size={48} className="opacity-20 text-slate-800" />
                <p className="text-sm font-semibold max-w-[200px] text-center text-slate-600">
                  Carica un file .docx
                </p>
                <input 
                  type="file" 
                  accept=".docx" 
                  onChange={handleFileUpload}
                  className="block w-full text-sm text-slate-500 file:mr-4 file:py-2 file:px-4 file:rounded-full file:border-0 file:text-sm file:font-semibold file:bg-blue-50 file:text-blue-700 hover:file:bg-blue-100 cursor-pointer"
                />
              </div>
            ) : (
               <div className="prose prose-sm max-w-none text-slate-900" dangerouslySetInnerHTML={{ __html: content }} />
            )}
          </div>
        )}

        {/* Resize Handle */}
        {!isMinimized && !isMaximized && (
          <div 
            className="absolute bottom-0 right-0 w-6 h-6 cursor-se-resize flex items-end justify-end p-1 select-none pointer-events-auto"
            onPointerDown={handleResizeDown}
            onPointerMove={handleResizeMove}
            onPointerUp={handleResizeUp}
            onPointerCancel={handleResizeUp}
          >
            <div className="w-2 h-2 border-r-2 border-b-2 border-slate-500/50 rounded-br-sm pointer-events-none" />
          </div>
        )}
      </div>

    </div>
  );
}
