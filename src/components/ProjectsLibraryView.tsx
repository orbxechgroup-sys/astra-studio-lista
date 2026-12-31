import React, { useMemo, useState } from 'react';
import {
  Archive,
  ChevronRight,
  Copy,
  Disc3,
  Folder,
  FolderPlus,
  Heart,
  MoreVertical,
  Pencil,
  Plus,
  Search,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { SleeveColorId, StudioFolder, StudioProject } from '../types/studio';
import { SLEEVE_COLOR_KEYS, SLEEVE_THEMES } from '../audio/defaults';
import { NOTE_NAMES, SCALE_DEFINITIONS } from '../audio/pitchMath';

interface ProjectsLibraryViewProps {
  projects: StudioProject[];
  folders: StudioFolder[];
  onOpenProject: (projectId: string) => void;
  onCreateProject: (data: {
    name: string;
    bpm: number;
    keyRoot: number;
    scale: StudioProject['tracks'][number]['autoTune']['scale'];
    folderId: string | null;
    sleeveColor: SleeveColorId;
  }) => void;
  onUpdateProject: (projectId: string, patch: Partial<StudioProject>) => void;
  onDuplicateProject: (projectId: string) => void;
  onDeleteProject: (projectId: string) => void;
  onCreateFolder: (name: string, color: SleeveColorId) => void;
  onUpdateFolder: (folderId: string, patch: Partial<StudioFolder>) => void;
  onDeleteFolder: (folderId: string) => void;
  onOpenSettings: () => void;
  onQuickRecord: () => void;
}

export const ProjectsLibraryView: React.FC<ProjectsLibraryViewProps> = ({
  projects,
  folders,
  onOpenProject,
  onCreateProject,
  onUpdateProject,
  onDuplicateProject,
  onDeleteProject,
  onCreateFolder,
  onUpdateFolder,
  onDeleteFolder,
  onOpenSettings,
  onQuickRecord,
}) => {
  const [tab, setTab] = useState<'projects' | 'folders'>('projects');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'recent' | 'name' | 'bpm'>('recent');
  const [showArchived, setShowArchived] = useState(false);
  const [activeFolderId, setActiveFolderId] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);

  // Create / Edit Project Modal
  const [projectModal, setProjectModal] = useState<{
    mode: 'create' | 'edit';
    project?: StudioProject;
  } | null>(null);
  const [pName, setPName] = useState('');
  const [pBpm, setPBpm] = useState(96);
  const [pKey, setPKey] = useState(9);
  const [pScale, setPScale] = useState<StudioProject['tracks'][number]['autoTune']['scale']>('minor');
  const [pFolder, setPFolder] = useState<string>('');
  const [pColor, setPColor] = useState<SleeveColorId>('coral');

  // Create / Edit Folder Modal
  const [folderModal, setFolderModal] = useState<{
    mode: 'create' | 'edit';
    folder?: StudioFolder;
  } | null>(null);
  const [fName, setFName] = useState('');
  const [fColor, setFColor] = useState<SleeveColorId>('cobalt');

  // Confirm delete modal
  const [confirmDelete, setConfirmDelete] = useState<{
    kind: 'project' | 'folder';
    id: string;
    name: string;
  } | null>(null);

  const archivedCount = useMemo(
    () => projects.filter((p) => p.archived).length,
    [projects]
  );

  const filteredProjects = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = projects.filter((p) => {
      if (showArchived ? !p.archived : p.archived) return false;
      if (activeFolderId && p.folderId !== activeFolderId) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        `${p.bpm}`.includes(q) ||
        NOTE_NAMES[p.tracks.find((t) => t.kind === 'vocal')?.autoTune.keyRoot ?? 0]
          .toLowerCase()
          .includes(q)
      );
    });
    if (sortBy === 'name') return [...list].sort((a, b) => a.name.localeCompare(b.name));
    if (sortBy === 'bpm') return [...list].sort((a, b) => b.bpm - a.bpm);
    return [...list].sort((a, b) => {
      if (a.favorite !== b.favorite) return a.favorite ? -1 : 1;
      return b.updatedAt - a.updatedAt;
    });
  }, [projects, search, sortBy, showArchived, activeFolderId]);

  const filteredFolders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return folders.filter((f) => !q || f.name.toLowerCase().includes(q));
  }, [folders, search]);

  const openCreateProject = () => {
    setPName(`Project #${projects.length + 1}`);
    setPBpm(96);
    setPKey(9);
    setPScale('minor');
    setPFolder(activeFolderId ?? '');
    setPColor(SLEEVE_COLOR_KEYS[projects.length % SLEEVE_COLOR_KEYS.length]);
    setProjectModal({ mode: 'create' });
  };

  const openEditProject = (p: StudioProject) => {
    const vocal = p.tracks.find((t) => t.kind === 'vocal');
    setPName(p.name);
    setPBpm(p.bpm);
    setPKey(vocal?.autoTune.keyRoot ?? 9);
    setPScale(vocal?.autoTune.scale ?? 'minor');
    setPFolder(p.folderId ?? '');
    setPColor(p.sleeveColor);
    setProjectModal({ mode: 'edit', project: p });
    setOpenMenuId(null);
  };

  const submitProjectModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!projectModal) return;
    if (projectModal.mode === 'create') {
      onCreateProject({
        name: pName.trim() || 'Untitled Session',
        bpm: Math.max(40, Math.min(240, pBpm || 96)),
        keyRoot: pKey,
        scale: pScale,
        folderId: pFolder || null,
        sleeveColor: pColor,
      });
    } else if (projectModal.project) {
      onUpdateProject(projectModal.project.id, {
        name: pName.trim() || projectModal.project.name,
        bpm: Math.max(40, Math.min(240, pBpm || 96)),
        folderId: pFolder || null,
        sleeveColor: pColor,
      });
    }
    setProjectModal(null);
  };

  const openCreateFolder = () => {
    setFName('');
    setFColor(SLEEVE_COLOR_KEYS[(folders.length + 1) % SLEEVE_COLOR_KEYS.length]);
    setFolderModal({ mode: 'create' });
  };

  const openEditFolder = (f: StudioFolder) => {
    setFName(f.name);
    setFColor(f.color);
    setFolderModal({ mode: 'edit', folder: f });
    setOpenMenuId(null);
  };

  const submitFolderModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderModal) return;
    if (folderModal.mode === 'create') {
      onCreateFolder(fName.trim() || 'New Folder', fColor);
    } else if (folderModal.folder) {
      onUpdateFolder(folderModal.folder.id, {
        name: fName.trim() || folderModal.folder.name,
        color: fColor,
      });
    }
    setFolderModal(null);
  };

  const activeFolderObj = folders.find((f) => f.id === activeFolderId) ?? null;

  return (
    <div
      className="library-view"
      onClick={() => openMenuId && setOpenMenuId(null)}
    >
      <div className="library-container">
        {/* Top Bar */}
        <div className="library-topbar">
          <div className="library-brand">
            <div className="brand-disc" />
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
                <h1>Sonex</h1>
                <span className="beta-tag">BETA</span>
              </div>
              <p>Zero-Lag Studio · Melodyne, Auto-Tune & Lossless Stems</p>
            </div>
          </div>

          <div className="library-topbar-actions">
            <button className="circle-icon-btn" onClick={onOpenSettings} title="All Studio Settings">
              <Settings size={17} />
            </button>
            <button className="btn-ink" onClick={openCreateProject}>
              <Plus size={15} />
              New Project
            </button>
          </div>
        </div>

        {/* Toggle + Search + Sort Row (matches Image 1 top & Image 2 middle!) */}
        <div className="library-controls-row">
          <div className="seg-switch">
            <button
              className={`seg-switch-btn ${tab === 'projects' && !showArchived ? 'active' : ''}`}
              onClick={() => {
                setTab('projects');
                setShowArchived(false);
              }}
            >
              <Disc3 size={14} />
              Project
            </button>
            <button
              className={`seg-switch-btn ${tab === 'folders' ? 'active' : ''}`}
              onClick={() => {
                setTab('folders');
                setShowArchived(false);
              }}
            >
              <Folder size={14} />
              Folder
            </button>
          </div>

          <div className="search-wrap">
            <Search size={15} color="#8c939f" />
            <input
              placeholder={tab === 'projects' ? 'Search project, BPM, key…' : 'Search folder…'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            {search && (
              <button
                style={{ border: 'none', background: 'transparent', padding: 2, color: '#8c939f' }}
                onClick={() => setSearch('')}
              >
                <X size={13} />
              </button>
            )}
          </div>

          {tab === 'projects' ? (
            <select
              className="sort-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as 'recent' | 'name' | 'bpm')}
              aria-label="Sort projects"
            >
              <option value="recent">Sort: Recent</option>
              <option value="name">Sort: Name</option>
              <option value="bpm">Sort: BPM</option>
            </select>
          ) : (
            <button className="btn-pill" onClick={openCreateFolder}>
              <FolderPlus size={14} />
              New Folder
            </button>
          )}
        </div>

        {/* Active Folder or Archive Filter Chip */}
        {(activeFolderObj || showArchived) && (
          <div className="folder-filter-banner">
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              {showArchived ? <Archive size={16} /> : <Folder size={16} />}
              <strong style={{ fontSize: 13.5 }}>
                {showArchived ? 'Archived Projects' : `Folder: ${activeFolderObj?.name}`}
              </strong>
            </div>
            <button
              className="btn-pill"
              style={{ height: 28, fontSize: 11.5 }}
              onClick={() => {
                setActiveFolderId(null);
                setShowArchived(false);
              }}
            >
              Back to All Projects
            </button>
          </div>
        )}

        {/* Projects Grid with Tactile Vinyl Sleeve Folder Pockets */}
        {tab === 'projects' && (
          <>
            {filteredProjects.length === 0 ? (
              <div className="empty-studio-card">
                <Disc3 size={34} color="#8c939f" />
                <strong style={{ fontSize: 16 }}>
                  {showArchived
                    ? 'No archived projects'
                    : search
                      ? 'No matching projects'
                      : 'No projects yet'}
                </strong>
                <span style={{ color: '#8c939f', maxWidth: 340 }}>
                  Create a new recording project or tap Quick Record to jump straight into the studio.
                </span>
                {!showArchived && (
                  <div style={{ display: 'flex', gap: 10, marginTop: 6 }}>
                    <button className="btn-coral" onClick={onQuickRecord}>
                      Quick Record
                    </button>
                    <button className="btn-pill" onClick={openCreateProject}>
                      <Plus size={14} />
                      New Project
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="vinyl-grid">
                {filteredProjects.map((project) => {
                  const theme = SLEEVE_THEMES[project.sleeveColor] ?? SLEEVE_THEMES.coral;
                  const vocal = project.tracks.find((t) => t.kind === 'vocal');
                  const keyLabel = vocal
                    ? `${NOTE_NAMES[vocal.autoTune.keyRoot]} ${SCALE_DEFINITIONS[vocal.autoTune.scale].label.split(' ')[0]}`
                    : '—';
                  const clipCount = project.tracks.reduce((acc, t) => acc + t.clips.length, 0);
                  const menuOpen = openMenuId === project.id;

                  return (
                    <div
                      key={project.id}
                      className="vinyl-card"
                      onClick={() => onOpenProject(project.id)}
                    >
                      <div className="vinyl-sleeve-stage">
                        <div
                          className="vinyl-back-pocket"
                          style={{ background: theme.bg }}
                        />
                        <div className="vinyl-disc">
                          <div className="vinyl-disc-shine" />
                          <div
                            className="vinyl-disc-label"
                            style={{ background: theme.glow }}
                          >
                            <div className="vinyl-disc-hole" />
                          </div>
                        </div>
                        <div
                          className="vinyl-front-pocket"
                          style={{
                            background: `linear-gradient(145deg, ${theme.front} 0%, ${theme.glow}cc 100%)`,
                          }}
                        >
                          <div className="vinyl-pocket-top">
                            <span>{project.tracks.length} TRACKS</span>
                            <button
                              className={`vinyl-fav-btn ${project.favorite ? 'active' : ''}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                onUpdateProject(project.id, { favorite: !project.favorite });
                              }}
                              title={project.favorite ? 'Remove favorite' : 'Favorite project'}
                            >
                              <Heart size={13} fill={project.favorite ? 'currentColor' : 'none'} />
                            </button>
                          </div>
                          <div className="vinyl-pocket-bottom">
                            <span>{project.bpm} BPM</span>
                            <span>{keyLabel}</span>
                          </div>
                        </div>
                      </div>

                      <div className="vinyl-card-meta">
                        <div style={{ minWidth: 0 }}>
                          <div className="vinyl-card-title">{project.name}</div>
                          <div className="vinyl-card-sub">
                            <span>{clipCount} clip{clipCount === 1 ? '' : 's'}</span>
                            <span>·</span>
                            <span>{Math.round(project.sampleRate / 1000)} kHz</span>
                          </div>
                        </div>

                        <button
                          className="card-menu-btn"
                          onClick={(e) => {
                            e.stopPropagation();
                            setOpenMenuId(menuOpen ? null : project.id);
                          }}
                          aria-label="Project options"
                        >
                          <MoreVertical size={16} />
                        </button>
                      </div>

                      {menuOpen && (
                        <div className="context-menu" onClick={(e) => e.stopPropagation()}>
                          <button
                            className="context-menu-item"
                            onClick={() => openEditProject(project)}
                          >
                            <Pencil size={14} /> Edit Details / Move
                          </button>
                          <button
                            className="context-menu-item"
                            onClick={() => {
                              onDuplicateProject(project.id);
                              setOpenMenuId(null);
                            }}
                          >
                            <Copy size={14} /> Duplicate Project
                          </button>
                          <button
                            className="context-menu-item"
                            onClick={() => {
                              onUpdateProject(project.id, { archived: !project.archived });
                              setOpenMenuId(null);
                            }}
                          >
                            <Archive size={14} />
                            {project.archived ? 'Unarchive Project' : 'Archive Project'}
                          </button>
                          <button
                            className="context-menu-item danger"
                            onClick={() => {
                              setConfirmDelete({
                                kind: 'project',
                                id: project.id,
                                name: project.name,
                              });
                              setOpenMenuId(null);
                            }}
                          >
                            <Trash2 size={14} /> Delete Project
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Archived Strip (matches Image 2 bottom middle!) */}
            {!showArchived && !activeFolderId && archivedCount > 0 && (
              <div className="archived-strip" onClick={() => setShowArchived(true)}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <Archive size={16} color="#5d6470" />
                  <span style={{ fontWeight: 600, fontSize: 13 }}>
                    {archivedCount} Archived project{archivedCount === 1 ? '' : 's'}
                  </span>
                </div>
                <ChevronRight size={16} color="#8c939f" />
              </div>
            )}
          </>
        )}

        {/* Folders CRUD Grid */}
        {tab === 'folders' && (
          <div className="folder-grid">
            {filteredFolders.length === 0 ? (
              <div className="empty-studio-card" style={{ gridColumn: '1 / -1' }}>
                <FolderPlus size={32} color="#8c939f" />
                <strong>No folders yet</strong>
                <span style={{ color: '#8c939f' }}>
                  Organize your beats, vocal sessions, and albums into folders.
                </span>
                <button className="btn-ink" onClick={openCreateFolder}>
                  <FolderPlus size={14} />
                  Create Folder
                </button>
              </div>
            ) : (
              filteredFolders.map((folder) => {
                const theme = SLEEVE_THEMES[folder.color] ?? SLEEVE_THEMES.cobalt;
                const count = projects.filter((p) => p.folderId === folder.id && !p.archived).length;
                const menuOpen = openMenuId === folder.id;

                return (
                  <div
                    key={folder.id}
                    className="folder-card"
                    onClick={() => {
                      setActiveFolderId(folder.id);
                      setTab('projects');
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                      <div
                        className="folder-icon-badge"
                        style={{ background: theme.bg, color: theme.accent }}
                      >
                        <Folder size={22} />
                      </div>
                      <button
                        className="card-menu-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpenMenuId(menuOpen ? null : folder.id);
                        }}
                      >
                        <MoreVertical size={16} />
                      </button>
                    </div>
                    <div>
                      <strong style={{ fontSize: 15, display: 'block' }}>{folder.name}</strong>
                      <span style={{ fontSize: 12, color: '#8c939f' }}>
                        {count} project{count === 1 ? '' : 's'}
                      </span>
                    </div>

                    {menuOpen && (
                      <div className="context-menu" onClick={(e) => e.stopPropagation()}>
                        <button
                          className="context-menu-item"
                          onClick={() => openEditFolder(folder)}
                        >
                          <Pencil size={14} /> Rename / Color
                        </button>
                        <button
                          className="context-menu-item danger"
                          onClick={() => {
                            setConfirmDelete({ kind: 'folder', id: folder.id, name: folder.name });
                            setOpenMenuId(null);
                          }}
                        >
                          <Trash2 size={14} /> Delete Folder
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>

      {/* Floating Pill Action Bar (Image 1 bottom left!) */}
      <div className="floating-nav-wrap">
        <button className="quick-rec-pill" onClick={onQuickRecord}>
          <span className="quick-rec-dot">
            <Disc3 size={13} color="#fff" />
          </span>
          <span className="qr-label">Quick Record</span>
        </button>

        <div className="floating-nav-pill">
          <button
            className={`fnav-item ${tab === 'projects' ? 'active' : ''}`}
            onClick={() => {
              setTab('projects');
              setShowArchived(false);
            }}
          >
            <Disc3 size={18} />
            Projects
          </button>
          <button
            className="fnav-plus-btn"
            onClick={tab === 'folders' ? openCreateFolder : openCreateProject}
            title={tab === 'folders' ? 'Create Folder' : 'Create Project'}
          >
            <Plus size={22} />
          </button>
          <button
            className={`fnav-item ${tab === 'folders' ? 'active' : ''}`}
            onClick={() => setTab('folders')}
          >
            <Folder size={18} />
            Folders
          </button>
          <button className="fnav-item" onClick={onOpenSettings}>
            <Settings size={18} />
            Settings
          </button>
        </div>
      </div>

      {/* Create / Edit Project Modal */}
      {projectModal && (
        <div className="modal-backdrop" onClick={() => setProjectModal(null)}>
          <form
            className="modal-card narrow"
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitProjectModal}
          >
            <div className="modal-head">
              <h3>{projectModal.mode === 'create' ? 'New Project' : 'Edit Project'}</h3>
              <button
                type="button"
                className="circle-icon-btn sm"
                onClick={() => setProjectModal(null)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field-stack">
                <label className="field-label">Project Name</label>
                <input
                  className="cer-input"
                  value={pName}
                  onChange={(e) => setPName(e.target.value)}
                  autoFocus
                  required
                />
              </div>

              <div className="grid-2">
                <div className="field-stack">
                  <label className="field-label">Tempo (BPM)</label>
                  <input
                    className="cer-input"
                    type="number"
                    min={40}
                    max={240}
                    value={pBpm}
                    onChange={(e) => setPBpm(Number(e.target.value))}
                  />
                </div>
                <div className="field-stack">
                  <label className="field-label">Folder</label>
                  <select
                    className="cer-select"
                    style={{ width: '100%', minWidth: 0, height: 38 }}
                    value={pFolder}
                    onChange={(e) => setPFolder(e.target.value)}
                  >
                    <option value="">Unfiled</option>
                    {folders.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {projectModal.mode === 'create' && (
                <div className="grid-2">
                  <div className="field-stack">
                    <label className="field-label">Key</label>
                    <select
                      className="cer-select"
                      style={{ width: '100%', minWidth: 0, height: 38 }}
                      value={pKey}
                      onChange={(e) => setPKey(Number(e.target.value))}
                    >
                      {NOTE_NAMES.map((n, i) => (
                        <option key={n} value={i}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field-stack">
                    <label className="field-label">Scale</label>
                    <select
                      className="cer-select"
                      style={{ width: '100%', minWidth: 0, height: 38 }}
                      value={pScale}
                      onChange={(e) =>
                        setPScale(e.target.value as StudioProject['tracks'][number]['autoTune']['scale'])
                      }
                    >
                      {Object.entries(SCALE_DEFINITIONS).map(([id, def]) => (
                        <option key={id} value={id}>
                          {def.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div className="field-stack">
                <label className="field-label">Vinyl Sleeve Color</label>
                <div className="swatch-row">
                  {SLEEVE_COLOR_KEYS.map((cid) => (
                    <button
                      type="button"
                      key={cid}
                      className={`swatch-dot ${pColor === cid ? 'active' : ''}`}
                      style={{ background: SLEEVE_THEMES[cid].glow }}
                      onClick={() => setPColor(cid)}
                      title={SLEEVE_THEMES[cid].label}
                    />
                  ))}
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn-pill" onClick={() => setProjectModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn-ink">
                {projectModal.mode === 'create' ? 'Create & Open' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Create / Edit Folder Modal */}
      {folderModal && (
        <div className="modal-backdrop" onClick={() => setFolderModal(null)}>
          <form
            className="modal-card narrow"
            onClick={(e) => e.stopPropagation()}
            onSubmit={submitFolderModal}
          >
            <div className="modal-head">
              <h3>{folderModal.mode === 'create' ? 'New Folder' : 'Edit Folder'}</h3>
              <button
                type="button"
                className="circle-icon-btn sm"
                onClick={() => setFolderModal(null)}
              >
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="field-stack">
                <label className="field-label">Folder Name</label>
                <input
                  className="cer-input"
                  placeholder="e.g. EP Demos, Late Night Vocals"
                  value={fName}
                  onChange={(e) => setFName(e.target.value)}
                  autoFocus
                  required
                />
              </div>
              <div className="field-stack">
                <label className="field-label">Color</label>
                <div className="swatch-row">
                  {SLEEVE_COLOR_KEYS.map((cid) => (
                    <button
                      type="button"
                      key={cid}
                      className={`swatch-dot ${fColor === cid ? 'active' : ''}`}
                      style={{ background: SLEEVE_THEMES[cid].glow }}
                      onClick={() => setFColor(cid)}
                    />
                  ))}
                </div>
              </div>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn-pill" onClick={() => setFolderModal(null)}>
                Cancel
              </button>
              <button type="submit" className="btn-ink">
                {folderModal.mode === 'create' ? 'Create Folder' : 'Save Folder'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Confirm Delete Modal */}
      {confirmDelete && (
        <div className="modal-backdrop" onClick={() => setConfirmDelete(null)}>
          <div className="modal-card narrow" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Delete {confirmDelete.kind === 'project' ? 'Project' : 'Folder'}?</h3>
            </div>
            <div className="modal-body">
              <p style={{ margin: 0, color: '#5d6470' }}>
                {confirmDelete.kind === 'project'
                  ? `This will permanently delete "${confirmDelete.name}" and its recorded vocal takes from local studio storage.`
                  : `This will remove folder "${confirmDelete.name}". Projects inside will be kept safely under Unfiled.`}
              </p>
            </div>
            <div className="modal-foot">
              <button className="btn-pill" onClick={() => setConfirmDelete(null)}>
                Cancel
              </button>
              <button
                className="btn-coral"
                style={{ background: '#dc2626' }}
                onClick={() => {
                  if (confirmDelete.kind === 'project') onDeleteProject(confirmDelete.id);
                  else {
                    onDeleteFolder(confirmDelete.id);
                    if (activeFolderId === confirmDelete.id) setActiveFolderId(null);
                  }
                  setConfirmDelete(null);
                }}
              >
                <Trash2 size={14} />
                Delete Permanently
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
