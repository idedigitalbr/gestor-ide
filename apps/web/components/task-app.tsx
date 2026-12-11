"use client";

import React, { useState, useMemo, useRef, useEffect, useCallback } from "react";
import dynamic from "next/dynamic";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import {
  mapCrmTaskToGestorTask,
  mapGestorTaskToCrmCreateInput,
  mapGestorTaskToCrmUpdateInput,
  normalizeTaskStatus,
  normalizeTaskPriority,
  type CrmProject,
  type CrmProjectManagement,
  type CrmProjectMember,
  type CrmProjectTask,
  type CrmUserProfile,
  type Task,
  type TaskFilter,
  type TaskStatus,
  type ViewMode,
  type TaskGroupBy,
  type CustomProjectView,
  type CustomViewOpenMode,
} from "@gestor-ide/core";
import { ideCrmClient } from "@gestor-ide/sdk";
import { useQueryClient } from "@tanstack/react-query";
import {
  useProjectCustomViews,
  useSaveCustomView,
  useDeleteCustomView,
  useReorderCustomViews,
  useManagements,
  useProjects,
  useProjectMembers,
  queryKeys,
  enqueueOutboxItem,
  clearOutboxQueue,
  subscribeIdSwap,
} from "@/lib/query";
import { CustomViewModal } from "@/components/custom-views/custom-view-modal";
import { EmbeddedCustomView } from "@/components/custom-views/embedded-custom-view";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { CrmLoginView } from "@/components/crm-login-view";
import {
  getCachedManagements,
  setCachedManagements,
  getCachedProjects,
  setCachedProjects,
  getCachedTasks,
  setCachedTasks,
  updateCachedTask,
  addCachedTask,
  removeCachedTask,
  getCachedSession,
  setCachedSession,
  clearGestorCache,
  getLocalTaskPresentation,
  setLocalTaskPresentation,
  removeLocalTaskPresentation,
} from "@/lib/gestor-cache";
import { Sidebar } from "@/components/sidebar";
import { AppHeader, type SubtaskDisplayMode } from "@/components/app-header";
import { ManagementsGridView } from "@/components/managements-grid-view";
import { ManagementProjectsView } from "@/components/management-projects-view";
import { ProjectHeader } from "@/components/project-header";
import { NewProjectDialog } from "@/components/new-project-dialog";
import { NewManagementDialog } from "@/components/new-management-dialog";
import type { ListDisplayMode } from "@/lib/list-view-options";
import {
  type ManagementSortOption,
  type ManagementFilters,
  DEFAULT_MANAGEMENT_FILTERS,
  type ManagementGroupBy,
  type ProjectSortOption,
  type ProjectFilters,
  DEFAULT_PROJECT_FILTERS,
  type ProjectGroupBy,
  type TaskSortOption,
  sortTasks,
} from "@/lib/organization-options";
import {
  applyBatchTaskDragAndDrop,
  applyTaskDragAndDrop,
  type TaskDropMode,
} from "@/lib/task-hierarchy";
import { canPerformProjectAction } from "@/lib/crm-permissions";
import { reconcileRemoteTasks } from "@/lib/task-sync";
import {
  MembersDialog,
  normalizeMemberRole,
  type TeamMemberItem,
  type CanonicalMemberRole,
} from "@/components/members-dialog";
import { TaskTable } from "@/components/task-table/task-table";
import { TaskKanban } from "@/components/task-kanban/task-kanban";
import { ErrorBoundary } from "@/components/error-boundary";
import { TaskAdditionalView } from "@/components/task-additional-view";
import { TaskModal } from "@/components/task-modal";
import { EmptyState } from "@/components/empty-state";
import { CrmConnectionDialog } from "@/components/crm-connection-dialog";
import { TaskTableSkeleton, TaskKanbanSkeleton } from "@/components/task-skeleton";
import { ProjectViewToolbar } from "@/components/project-view-toolbar";
import { cn } from "@/lib/utils";
import { useCalendarDialog } from "@/components/calendar-dialog-context";
import { MobileFab } from "@/components/mobile-fab";
import { MobileBottomNav } from "@/components/mobile-bottom-nav";
import { MobileMenuDrawer } from "@/components/mobile-menu-drawer";
import { setGlobalFallbackBackHandler } from "@/lib/use-mobile-back-button";

function getHighestCodeNumber(list: Task[]): number {
  let max = 100;
  for (const task of list) {
    const match = task.code?.match(/(?:IDE|PLAN)-(\d+)/);
    if (match && match[1]) {
      const num = parseInt(match[1], 10);
      if (!isNaN(num) && num > max) max = num;
    }
  }
  return max;
}

const ProjectTasksCanvas = dynamic(
  () => import("@/components/canvas/project-tasks-canvas").then((mod) => mod.ProjectTasksCanvas),
  {
    ssr: false,
    loading: () => (
      <div className="flex h-[75vh] w-full items-center justify-center rounded-xl border border-border bg-card">
        <div className="flex flex-col items-center gap-2">
          <div className="size-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-xs text-muted-foreground">Carregando Canvas v2...</p>
        </div>
      </div>
    ),
  }
);

export function TaskApp({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const isSecondaryPage = pathname !== "/";
  const isCalendarPage = pathname === "/projects/calendar";
  const {
    openCreateDialog,
    canCreate: canCreateCalendarEvent,
  } = useCalendarDialog();
  const [isNewProjectOpen, setIsNewProjectOpen] = useState(false);
  const [isNewManagementOpen, setIsNewManagementOpen] = useState(false);
  const [listSearch, setListSearch] = useState("");
  const [onlyMyManagements, setOnlyMyManagements] = useState(() => {
    try { return localStorage.getItem("gestor_only_my_managements") !== "false"; } catch { return true; }
  });
  const [onlyMyProjects, setOnlyMyProjects] = useState(() => {
    try { return localStorage.getItem("gestor_only_my_projects") !== "false"; } catch { return true; }
  });
  const [onlyMyTasks, setOnlyMyTasks] = useState(() => {
    try { return localStorage.getItem("gestor_only_my_tasks") === "true"; } catch { return false; }
  });
  const [onlyMyTaskNotifications, setOnlyMyTaskNotifications] = useState(() => {
    try { return localStorage.getItem("gestor_only_my_task_notifications") !== "false"; } catch { return true; }
  });
  // Preferência: Ativar barra lateral (Sidebar retrátil). Padrão: false (desativada)
  const [isSidebarEnabled, setIsSidebarEnabled] = useState(() => {
    try { return localStorage.getItem("gestor_sidebar_enabled") === "true"; } catch { return false; }
  });
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
    try {
      const saved = localStorage.getItem("gestor_sidebar_open");
      return saved !== null ? saved === "true" : true;
    } catch {
      return true;
    }
  });
  const [membershipRetry, setMembershipRetry] = useState(0);
  const [projectMembership, setProjectMembership] = useState<{
    userId: string;
    projectIds: Set<string> | null;
    error: boolean;
  } | null>(null);
  const [managementVisibility, setManagementVisibility] = useState("all");
  const [projectStatus, setProjectStatus] = useState("all");
  const [managementViewMode, setManagementViewMode] = useState<ListDisplayMode>("cards");
  const [projectViewMode, setProjectViewMode] = useState<ListDisplayMode>(() => {
    if (typeof window === "undefined") return "cards";
    try {
      const saved = localStorage.getItem("gestor_project_view_mode");
      return saved === "list" ? "list" : "cards";
    } catch {
      return "cards";
    }
  });

  const handleProjectViewModeChange = (mode: ListDisplayMode) => {
    setProjectViewMode(mode);
    try {
      localStorage.setItem("gestor_project_view_mode", mode);
    } catch {}
  };

  const [cardColumns, setCardColumns] = useState<3 | 4 | 5>(() => {
    if (typeof window === "undefined") return 4;
    try {
      const saved = localStorage.getItem("gestor_card_columns");
      if (saved === "3") return 3;
      if (saved === "5") return 5;
      return 4;
    } catch {
      return 4;
    }
  });

  const handleCardColumnsChange = (cols: 3 | 4 | 5) => {
    setCardColumns(cols);
    try {
      localStorage.setItem("gestor_card_columns", String(cols));
    } catch {}
  };

  // Estados de ordenação, filtros e agrupamento para Gestões
  const [managementSort, setManagementSort] = useState<ManagementSortOption>(() => {
    if (typeof window === "undefined") return "none";
    try {
      return (localStorage.getItem("gestor_management_sort") as ManagementSortOption) || "none";
    } catch {
      return "none";
    }
  });

  const handleManagementSortChange = (sort: ManagementSortOption) => {
    setManagementSort(sort);
    try {
      localStorage.setItem("gestor_management_sort", sort);
    } catch {}
  };

  const [managementFilters, setManagementFilters] = useState<ManagementFilters>(() => {
    if (typeof window === "undefined") return DEFAULT_MANAGEMENT_FILTERS;
    try {
      const saved = localStorage.getItem("gestor_management_filters");
      return saved ? JSON.parse(saved) : DEFAULT_MANAGEMENT_FILTERS;
    } catch {
      return DEFAULT_MANAGEMENT_FILTERS;
    }
  });

  const handleManagementFiltersChange = (newFilters: ManagementFilters) => {
    setManagementFilters(newFilters);
    if (newFilters.visibility !== managementVisibility) {
      setManagementVisibility(newFilters.visibility);
    }
    try {
      localStorage.setItem("gestor_management_filters", JSON.stringify(newFilters));
    } catch {}
  };

  const [managementGroupBy, setManagementGroupBy] = useState<ManagementGroupBy>(() => {
    if (typeof window === "undefined") return "none";
    try {
      return (localStorage.getItem("gestor_management_group_by") as ManagementGroupBy) || "none";
    } catch {
      return "none";
    }
  });

  const handleManagementGroupByChange = (groupByOpt: ManagementGroupBy) => {
    setManagementGroupBy(groupByOpt);
    try {
      localStorage.setItem("gestor_management_group_by", groupByOpt);
    } catch {}
  };

  // Estados de ordenação, filtros e agrupamento para Projetos
  const [projectSort, setProjectSort] = useState<ProjectSortOption>(() => {
    if (typeof window === "undefined") return "none";
    try {
      return (localStorage.getItem("gestor_project_sort") as ProjectSortOption) || "none";
    } catch {
      return "none";
    }
  });

  const handleProjectSortChange = (sort: ProjectSortOption) => {
    setProjectSort(sort);
    try {
      localStorage.setItem("gestor_project_sort", sort);
    } catch {}
  };

  const [projectFilters, setProjectFilters] = useState<ProjectFilters>(() => {
    if (typeof window === "undefined") return DEFAULT_PROJECT_FILTERS;
    try {
      const saved = localStorage.getItem("gestor_project_filters");
      return saved ? JSON.parse(saved) : DEFAULT_PROJECT_FILTERS;
    } catch {
      return DEFAULT_PROJECT_FILTERS;
    }
  });

  const handleProjectFiltersChange = (newFilters: ProjectFilters) => {
    setProjectFilters(newFilters);
    if (newFilters.status !== projectStatus) {
      setProjectStatus(newFilters.status);
    }
    try {
      localStorage.setItem("gestor_project_filters", JSON.stringify(newFilters));
    } catch {}
  };

  const [projectGroupBy, setProjectGroupBy] = useState<ProjectGroupBy>(() => {
    if (typeof window === "undefined") return "none";
    try {
      return (localStorage.getItem("gestor_project_group_by") as ProjectGroupBy) || "none";
    } catch {
      return "none";
    }
  });

  const handleProjectGroupByChange = (groupByOpt: ProjectGroupBy) => {
    setProjectGroupBy(groupByOpt);
    try {
      localStorage.setItem("gestor_project_group_by", groupByOpt);
    } catch {}
  };

  // Estado de ordenação para Tarefas
  const [taskSort, setTaskSort] = useState<TaskSortOption>(() => {
    if (typeof window === "undefined") return "none";
    try {
      return (localStorage.getItem("gestor_task_sort") as TaskSortOption) || "none";
    } catch {
      return "none";
    }
  });

  const handleTaskSortChange = (sort: TaskSortOption) => {
    setTaskSort(sort);
    try {
      localStorage.setItem("gestor_task_sort", sort);
    } catch {}
  };

  const handleResetManagementSettings = () => {
    setManagementSort("none");
    setManagementFilters(DEFAULT_MANAGEMENT_FILTERS);
    setManagementVisibility("all");
    setManagementGroupBy("none");
    setListSearch("");
    try {
      localStorage.removeItem("gestor_management_sort");
      localStorage.removeItem("gestor_management_filters");
      localStorage.removeItem("gestor_management_group_by");
    } catch {}
  };

  const handleResetProjectSettings = () => {
    setProjectSort("none");
    setProjectFilters(DEFAULT_PROJECT_FILTERS);
    setProjectStatus("all");
    setProjectGroupBy("none");
    setListSearch("");
    try {
      localStorage.removeItem("gestor_project_sort");
      localStorage.removeItem("gestor_project_filters");
      localStorage.removeItem("gestor_project_group_by");
    } catch {}
  };
  const [currentTime, setCurrentTime] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const searchParams = useSearchParams();
  const initialModal = searchParams.get("modal");

  // Estados de gestão e projeto com persistência
  const [selectedManagementId, setSelectedManagementId] = useState<string | null>(() => {
    try {
      return localStorage.getItem("gestor_selected_management_id") || null;
    } catch {
      return null;
    }
  });

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(() => {
    try {
      return localStorage.getItem("gestor_selected_project_id") || null;
    } catch {
      return null;
    }
  });

  // Renderização instantânea (0ms no F5): inicializa direto do cache
  const [tasks, setTasks] = useState<Task[]>(() => {
    try {
      const cached = selectedManagementId && !selectedProjectId ? null : getCachedTasks(selectedProjectId);
      if (cached && cached.length > 0) return cached;
    } catch {}
    return [];
  });

  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    try {
      const saved = localStorage.getItem("gestor_task_view_mode");
      return saved === "kanban" || saved === "table" || saved === "calendar" || saved === "gantt" || saved === "workload" || saved === "canvas"
        ? (saved as ViewMode)
        : "table";
    } catch {
      return "table";
    }
  });

  // Visualizações Personalizadas por Projeto via TanStack Query + IndexedDB
  const { views: customViews } = useProjectCustomViews(selectedProjectId);
  const saveCustomViewMutation = useSaveCustomView(selectedProjectId);
  const deleteCustomViewMutation = useDeleteCustomView(selectedProjectId);
  const reorderCustomViewsMutation = useReorderCustomViews(selectedProjectId);

  const [activeCustomViewId, setActiveCustomViewId] = useState<string | null>(null);
  const [isCustomViewModalOpen, setIsCustomViewModalOpen] = useState(false);
  const [editingCustomView, setEditingCustomView] = useState<CustomProjectView | null>(null);
  const [viewToDelete, setViewToDelete] = useState<CustomProjectView | null>(null);

  // Reseta a view ativa ao trocar de projeto (padrão de ajuste de estado sem cascata de efeitos)
  const [prevProjectIdForView, setPrevProjectIdForView] = useState(selectedProjectId);
  if (selectedProjectId !== prevProjectIdForView) {
    setPrevProjectIdForView(selectedProjectId);
    setActiveCustomViewId(null);
  }

  const handleViewModeChange = useCallback((mode: ViewMode) => {
    setActiveCustomViewId(null);
    setViewMode(mode);
    try {
      localStorage.setItem("gestor_task_view_mode", mode);
    } catch {}
  }, []);

  const activeCustomView = useMemo(() => {
    if (!activeCustomViewId || !selectedProjectId) return null;
    return customViews.find((v) => v.id === activeCustomViewId) || null;
  }, [activeCustomViewId, selectedProjectId, customViews]);

  const handleSaveCustomView = useCallback(
    async (viewData: {
      id?: string;
      name: string;
      icon: string;
      url: string;
      openMode: CustomViewOpenMode;
    }) => {
      if (!selectedProjectId) return;
      try {
        await saveCustomViewMutation.mutateAsync(viewData);
      } catch (err) {
        console.error("Erro ao salvar visualização customizada:", err);
      }
    },
    [selectedProjectId, saveCustomViewMutation]
  );

  const handleDeleteCustomView = useCallback(
    async (viewId: string) => {
      if (!selectedProjectId) return;
      if (activeCustomViewId === viewId) {
        setActiveCustomViewId(null);
      }
      setViewToDelete(null);
      try {
        await deleteCustomViewMutation.mutateAsync(viewId);
      } catch (err) {
        console.error("Erro ao excluir visualização customizada:", err);
      }
    },
    [selectedProjectId, activeCustomViewId, deleteCustomViewMutation]
  );

  const handleReorderCustomViews = useCallback(
    async (newViews: CustomProjectView[]) => {
      if (!selectedProjectId) return;
      try {
        await reorderCustomViewsMutation.mutateAsync(newViews);
      } catch (err) {
        console.error("Erro ao reordenar visualizações customizadas:", err);
      }
    },
    [selectedProjectId, reorderCustomViewsMutation]
  );

  // Estados de visualização ClickUp: subtarefas, tarefas fechadas e campos
  const [subtaskMode, setSubtaskMode] = useState<SubtaskDisplayMode>("collapsed");
  const [showClosedTasks, setShowClosedTasks] = useState(true);
  const [showClosedSubtasks] = useState(true);
  const [isFieldsModalOpen, setIsFieldsModalOpen] = useState(false);

  // Estado de Integração com a API Central do IDE CRM
  const [isApiReachable, setIsApiReachable] = useState(false);
  const [isConnectedCrm, setIsConnectedCrm] = useState<boolean>(() => {
    return Boolean(getCachedSession());
  });
  const [isBootstrapping, setIsBootstrapping] = useState<boolean>(() => {
    return !(getCachedSession() && getCachedManagements());
  });
  const [currentUser, setCurrentUser] = useState<CrmUserProfile | null>(() => {
    return getCachedSession();
  });
  const [isCrmModalOpen, setIsCrmModalOpen] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);

  // Se já temos tarefas ou gestões em cache, NÃO mostramos skeleton no F5!
  const [isSyncingTasks, setIsSyncingTasks] = useState<boolean>(() => {
    try {
      const cached = selectedManagementId && !selectedProjectId ? null : getCachedTasks(selectedProjectId);
      if (cached && cached.length > 0) return false;
      if (!selectedProjectId && !selectedManagementId && getCachedManagements()) return false;
    } catch {}
    return true;
  });

  // Dados sincronizados do IDE CRM via TanStack Query + Cache Local
  const queryClient = useQueryClient();
  const { managements: queryManagements } = useManagements(isConnectedCrm);
  const { projects: queryProjects } = useProjects(undefined, isConnectedCrm);
  const { members: queryProjectMembers } = useProjectMembers(
    selectedProjectId,
    isConnectedCrm
  );

  const [managements, setManagements] = useState<CrmProjectManagement[]>(() => {
    return getCachedManagements() || [];
  });
  const [projects, setProjects] = useState<CrmProject[]>(() => {
    return getCachedProjects() || [];
  });

  // Sincronização e swap reativo de IDs temporários para IDs definitivos do CRM
  useEffect(() => {
    const unsub = subscribeIdSwap((tempId, realId, realTask) => {
      let finalSynced: Task | null = null;
      setTasks((prev) =>
        prev.map((t) => {
          if (t.id === tempId) {
            const synced = mapCrmTaskToGestorTask(realTask, 0);
            finalSynced = {
              ...synced,
              id: realId,
              assigneeId: synced.assigneeId || t.assigneeId,
              assignee: synced.assignee || t.assignee,
              assigneeAvatar: synced.assigneeAvatar || t.assigneeAvatar,
              assigneeIds: synced.assigneeIds && synced.assigneeIds.length > 0 ? synced.assigneeIds : t.assigneeIds,
            };
            return finalSynced;
          }
          return t;
        })
      );
      removeCachedTask(tempId);
      if (finalSynced) {
        addCachedTask(finalSynced);
      } else {
        const synced = mapCrmTaskToGestorTask(realTask, 0);
        addCachedTask(synced);
      }
    });
    return unsub;
  }, []);

  const [projectMembers, setProjectMembers] = useState<{
    projectId: string;
    members: CrmProjectMember[];
  } | null>(null);

  useEffect(() => {
    if (!selectedProjectId || !isConnectedCrm) return;
    let cancelled = false;
    void ideCrmClient.listProjectMembers(selectedProjectId).then((result) => {
      if (!cancelled) setProjectMembers({ projectId: selectedProjectId, members: result.members });
    }).catch(() => {
      if (!cancelled) {
        setProjectMembers(null);
        setSyncError("Não foi possível carregar os membros deste projeto.");
      }
    });
    return () => { cancelled = true; };
  }, [selectedProjectId, isConnectedCrm]);

  // Contador de requisições ativas para cancelar/ignorar respostas obsoletas (race condition)
  const activeRequestIdRef = useRef(0);
  const taskUpdateVersionsRef = useRef(new Map<string, number>());
  const pendingTaskCountsRef = useRef(new Map<string, number>());
  const pendingTaskIdsRef = useRef(new Set<string>());
  const lastBackgroundSyncRef = useRef(0);

  const trackPendingTask = useCallback((taskId: string) => {
    const next = (pendingTaskCountsRef.current.get(taskId) ?? 0) + 1;
    pendingTaskCountsRef.current.set(taskId, next);
    pendingTaskIdsRef.current.add(taskId);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = (pendingTaskCountsRef.current.get(taskId) ?? 1) - 1;
      if (current <= 0) {
        pendingTaskCountsRef.current.delete(taskId);
        pendingTaskIdsRef.current.delete(taskId);
      } else {
        pendingTaskCountsRef.current.set(taskId, current);
      }
    };
  }, []);

  // Monotonic collision-free code counter initialized above existing tasks
  const nextCodeNumberRef = useRef(100);

  // Filters state
  const [filters, setFilters] = useState<TaskFilter>({
    search: "",
    status: "Todos",
    priority: "Todas",
    statuses: [],
    assignees: [],
    priorities: [],
    tags: [],
    dueDateCategory: "all",
    taskType: "all",
  });

  // Agrupamento: Padrão é "Nenhum" ("none") conforme solicitado
  const [groupBy, setGroupBy] = useState<TaskGroupBy>("none");

  // Modal state
  const [isModalOpen, setIsModalOpen] = useState(Boolean(initialModal));
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(() => {
    if (initialModal && initialModal !== "new") {
      const found = tasks.find(
        (t) => t.id === initialModal || t.code === initialModal
      );
      return found ? found.id : null;
    }
    return null;
  });
  const [modalInitialStatus, setModalInitialStatus] = useState<TaskStatus>("PENDENTE");
  const [hasModalRemoteConflict, setHasModalRemoteConflict] = useState(false);
  const [isProjectMembersOpen, setIsProjectMembersOpen] = useState(false);
  const [managementForMembersDialog, setManagementForMembersDialog] = useState<CrmProjectManagement | null>(null);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);

  const handleGlobalBackRef = useRef<() => boolean>(() => false);
  useEffect(() => {
    handleGlobalBackRef.current = () => {
      if (isMobileMenuOpen) {
        setIsMobileMenuOpen(false);
        return true;
      }
      if (isProjectMembersOpen) {
        setIsProjectMembersOpen(false);
        return true;
      }
      if (isNewProjectOpen) {
        setIsNewProjectOpen(false);
        return true;
      }
      if (isNewManagementOpen) {
        setIsNewManagementOpen(false);
        return true;
      }
      if (isFieldsModalOpen) {
        setIsFieldsModalOpen(false);
        return true;
      }
      if (isCustomViewModalOpen) {
        setIsCustomViewModalOpen(false);
        return true;
      }
      if (isCrmModalOpen) {
        setIsCrmModalOpen(false);
        return true;
      }
      if (selectedProjectId) {
        handleSelectProject(null);
        return true;
      }
      if (selectedManagementId) {
        handleSelectManagement(null);
        return true;
      }
      if (isSecondaryPage) {
        router.push("/");
        return true;
      }
      return false;
    };
  });

  useEffect(() => {
    setGlobalFallbackBackHandler(() => handleGlobalBackRef.current());
    return () => {
      setGlobalFallbackBackHandler(null);
    };
  }, []);
  const isModalDirtyRef = useRef(false);
  const isModalOpenRef = useRef(isModalOpen);
  useEffect(() => {
    isModalOpenRef.current = isModalOpen;
    if (!isModalOpen) {
      isModalDirtyRef.current = false;
    }
  }, [isModalOpen]);

  const selectedTaskIdRef = useRef(selectedTaskId);
  useEffect(() => {
    selectedTaskIdRef.current = selectedTaskId;
  }, [selectedTaskId]);

  const tasksRef = useRef(tasks);
  useEffect(() => {
    tasksRef.current = tasks;
  }, [tasks]);
  const handledInitialModalRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialModal || handledInitialModalRef.current === initialModal) return;
    if (initialModal === "new") {
      handledInitialModalRef.current = initialModal;
      return;
    }
    const found = tasks.find((t) => t.id === initialModal || t.code === initialModal);
    if (found) {
      handledInitialModalRef.current = initialModal;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setSelectedTaskId(found.id);
      setIsModalOpen(true);
    }
  }, [initialModal, tasks]);

  const projectsRef = useRef(projects);
  useEffect(() => {
    projectsRef.current = projects;
  }, [projects]);

  const isConnectedCrmRef = useRef(isConnectedCrm);
  useEffect(() => {
    isConnectedCrmRef.current = isConnectedCrm;
  }, [isConnectedCrm]);

  const selectedManagementIdRef = useRef(selectedManagementId);
  useEffect(() => {
    selectedManagementIdRef.current = selectedManagementId;
  }, [selectedManagementId]);

  const selectedProjectIdRef = useRef(selectedProjectId);
  useEffect(() => {
    selectedProjectIdRef.current = selectedProjectId;
  }, [selectedProjectId]);

  useEffect(() => {
    function handleAccountUpdated(event: Event) {
      const detail = (
        event as CustomEvent<{
          name?: string | null;
          email?: string;
          avatarUrl?: string | null;
        }>
      ).detail;
      if (!detail) return;
      setCurrentUser((prev) => {
        if (!prev) return prev;
        const next: CrmUserProfile = {
          ...prev,
          name: detail.name !== undefined ? detail.name : prev.name,
          email: detail.email ?? prev.email,
          avatarUrl: detail.avatarUrl !== undefined ? detail.avatarUrl : prev.avatarUrl,
        };
        setCachedSession(next);
        return next;
      });
    }
    window.addEventListener("gestor:account-updated", handleAccountUpdated);
    return () => window.removeEventListener("gestor:account-updated", handleAccountUpdated);
  }, []);

  // Busca direcionada e rápida de tarefas baseada no projeto ou gestão selecionados (com SWR)
  const loadTasks = useCallback(
    async (
      projectIdFilter: string | null,
      managementIdFilter: string | null,
      availableProjects?: CrmProject[],
      silent = false
    ) => {
      if (!isConnectedCrmRef.current) {
        setIsSyncingTasks(false);
        return;
      }

      const currentRequestId = ++activeRequestIdRef.current;
      const cached = managementIdFilter && !projectIdFilter ? null : getCachedTasks(projectIdFilter);

      // Se não há cache e não é silencioso, exibe o skeleton estrutural
      if (!silent && (!cached || cached.length === 0)) {
        setIsSyncingTasks(true);
      }

      try {
        setSyncError(null);
        let loadedTasks: CrmProjectTask[] = [];

        if (projectIdFilter) {
          // Busca direcionada para o projeto selecionado
          const res = await ideCrmClient.listTasks({ projectId: projectIdFilter });
          if (currentRequestId !== activeRequestIdRef.current) return;
          loadedTasks = res.tasks ?? [];
        } else if (managementIdFilter) {
          // Busca as tarefas dos projetos daquela gestão
          const currentProjects = availableProjects ?? projectsRef.current;
          const mgmtProjects = currentProjects.filter(
            (p) => p.projectManagementId === managementIdFilter
          );

          if (mgmtProjects.length === 1 && mgmtProjects[0]?.id) {
            const res = await ideCrmClient.listTasks({ projectId: mgmtProjects[0].id });
            if (currentRequestId !== activeRequestIdRef.current) return;
            loadedTasks = res.tasks ?? [];
          } else if (mgmtProjects.length > 1) {
            const responses = await Promise.all(
              mgmtProjects.map((p) =>
                ideCrmClient.listTasks({ projectId: p.id })
              )
            );
            if (currentRequestId !== activeRequestIdRef.current) return;
            loadedTasks = responses.flatMap((r) => r.tasks ?? []);
          } else {
            loadedTasks = [];
          }
        } else {
          // Todas as gestões
          const res = await ideCrmClient.listTasks();
          if (currentRequestId !== activeRequestIdRef.current) return;
          loadedTasks = res.tasks ?? [];
        }

        const mapped = loadedTasks.map((t, idx) => ({
          ...mapCrmTaskToGestorTask(t, idx),
          ...getLocalTaskPresentation(t.id),
        }));
        const syncOptions = {
          editingTaskId: isModalOpenRef.current ? selectedTaskIdRef.current : null,
          isModalDirty: isModalDirtyRef.current,
          pendingTaskIds: pendingTaskIdsRef.current,
        };
        const previewReconcile = reconcileRemoteTasks(tasksRef.current, mapped, syncOptions);
        setHasModalRemoteConflict(previewReconcile.hasEditingConflict);
        setTasks((prevLocal) => {
          const reconciled = reconcileRemoteTasks(prevLocal, mapped, syncOptions);
          if (projectIdFilter || !managementIdFilter) {
            setCachedTasks(projectIdFilter, reconciled.tasks);
          }
          nextCodeNumberRef.current = getHighestCodeNumber(reconciled.tasks) + 1;
          return reconciled.tasks;
        });
        lastBackgroundSyncRef.current = Date.now();
      } catch (error) {
        if (currentRequestId !== activeRequestIdRef.current) return;
        console.warn("Falha na atualização das tarefas do CRM:", error instanceof Error ? error.message : "Erro desconhecido");
        if (!silent) {
          if (cached) setTasks(cached);
          setSyncError("Não foi possível atualizar as tarefas do CRM. Tente novamente.");
        }
      } finally {
        if (currentRequestId === activeRequestIdRef.current) {
          setIsSyncingTasks(false);
        }
      }
    },
    []
  );

  // Sincronização global ultra-otimizada (paralela e sem travar a UI)
  const syncGenerationRef = useRef(0);
  const syncWithIdeCrm = useCallback(
    async (
      projectIdFilter?: string | null,
      managementIdFilter?: string | null
    ) => {
      const generation = ++syncGenerationRef.current;
      const isCurrent = () => generation === syncGenerationRef.current;
      try {
        const session = await ideCrmClient.getSession();
        if (!isCurrent()) return;
        if (!session || !session.authenticated || !session.user) {
          queryClient.clear();
          clearGestorCache();
          setManagements([]);
          setProjects([]);
          setIsApiReachable(Boolean(session));
          isConnectedCrmRef.current = false;
          setIsConnectedCrm(false);
          setCurrentUser(null);
          setCachedSession(null);
          setTasks([]);
          setSelectedManagementId(null);
          setSelectedProjectId(null);
          try {
            localStorage.removeItem("gestor_selected_management_id");
            localStorage.removeItem("gestor_selected_project_id");
          } catch {}
          setIsSyncingTasks(false);
          setIsBootstrapping(false);
          return;
        }

        const previousUser = getCachedSession();
        if (previousUser && previousUser.id !== session.user.id) {
          clearGestorCache();
          queryClient.clear();
          void clearOutboxQueue().catch(() => {});
          setManagements([]);
          setProjects([]);
          setTasks([]);
        }

        // Dispara em paralelo sem waterfalls bloqueantes:
        // 1) Gestões
        // 2) Projetos
        // 3) Membros
        // 4) Tarefas do projeto atual (em modo silencioso se já houver cache)
        const hasCached = !managementIdFilter || Boolean(projectIdFilter)
          ? Boolean(getCachedTasks(projectIdFilter ?? null)?.length)
          : false;
        const withRetry = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
          try {
            return await fn();
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 1000));
            return fn().catch(() => null);
          }
        };
        const [managementsRes, projectsRes, membersRes] = await Promise.all([
          withRetry(() => ideCrmClient.listManagements()),
          withRetry(() => ideCrmClient.listProjects()),
          withRetry(() => ideCrmClient.listProjectMembers(projectIdFilter ?? undefined)),
        ]);
        if (!isCurrent()) return;

        const loadedManagements = managementsRes?.managements ?? [];
        const loadedProjects = projectsRes?.projects ?? [];

        setIsApiReachable(true);
        isConnectedCrmRef.current = true;
        setIsConnectedCrm(true);
        setCurrentUser(session.user);
        setCachedSession(session.user);

        if (managementsRes) {
          setManagements(loadedManagements);
          setCachedManagements(loadedManagements);
          if (
            selectedManagementIdRef.current &&
            !loadedManagements.some((m) => m.id === selectedManagementIdRef.current)
          ) {
            setSelectedManagementId(null);
            setSelectedProjectId(null);
            try {
              localStorage.removeItem("gestor_selected_management_id");
              localStorage.removeItem("gestor_selected_project_id");
            } catch {}
          }
        }
        if (projectsRes) {
          setProjects(loadedProjects);
          setCachedProjects(loadedProjects);
          if (
            selectedProjectIdRef.current &&
            !loadedProjects.some((p) => p.id === selectedProjectIdRef.current)
          ) {
            setSelectedProjectId(null);
            try {
              localStorage.removeItem("gestor_selected_project_id");
            } catch {}
          }
        }
        if (membersRes?.members) {
          if (!projectIdFilter) {
            const uid = session.user.id;
            setProjectMembership({
              userId: uid,
              projectIds: new Set(
                membersRes.members
                  .filter((member) => member.userId === uid)
                  .map((member) => member.projectId)
              ),
              error: false,
            });
          }
        }
        setIsBootstrapping(false);

        if (managementIdFilter && !projectIdFilter && !projectsRes) {
          setSyncError("Não foi possível carregar os projetos da gestão. Tente novamente.");
          setIsSyncingTasks(false);
        } else {
          await loadTasks(projectIdFilter ?? null, managementIdFilter ?? null, loadedProjects, hasCached);
          // Banner só quando nada carregou; falha parcial com dado na
          // tela é log, não alarme vermelho pro usuário
          if (!managementsRes && !projectsRes && isCurrent()) {
            setSyncError("Não foi possível atualizar todas as gestões e projetos do CRM.");
          }
        }
        if (isCurrent()) {
          void queryClient.invalidateQueries({ queryKey: ["managements"] });
          void queryClient.invalidateQueries({ queryKey: ["projects"] });
        }
      } catch {
        if (!isCurrent()) return;
        setIsApiReachable(false);
        isConnectedCrmRef.current = false;
        setIsConnectedCrm(false);
        setSyncError("Não foi possível conectar ao CRM. Verifique a conexão e atualize os dados.");
        setIsSyncingTasks(false);
        setIsBootstrapping(false);
      }
    },
    [loadTasks, queryClient]
  );

  useEffect(() => {
    // A sessão vem de uma API externa e só pode ser validada no cliente.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void syncWithIdeCrm(selectedProjectId, selectedManagementId);
    // Executa apenas uma vez na montagem inicial
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!isConnectedCrm || isSecondaryPage) return;

    const triggerBackgroundSync = (minAgeMs: number) => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      if (pendingTaskIdsRef.current.size > 0) return;
      if (Date.now() - lastBackgroundSyncRef.current < minAgeMs) return;
      lastBackgroundSyncRef.current = Date.now();
      void loadTasks(
        selectedProjectIdRef.current,
        selectedManagementIdRef.current,
        undefined,
        true
      );
    };

    const intervalId = window.setInterval(() => triggerBackgroundSync(25_000), 30_000);
    const onVisibilityOrFocus = () => triggerBackgroundSync(15_000);

    window.addEventListener("focus", onVisibilityOrFocus);
    document.addEventListener("visibilitychange", onVisibilityOrFocus);
    return () => {
      window.clearInterval(intervalId);
      window.removeEventListener("focus", onVisibilityOrFocus);
      document.removeEventListener("visibilitychange", onVisibilityOrFocus);
    };
  }, [isConnectedCrm, isSecondaryPage, loadTasks]);

  // Sync local é a fonte fresca; query persistida só entra se o sync
  // ainda não trouxe nada. Query velha nunca vence dado recém-sincronizado.
  const effectiveManagements =
    managements.length > 0 ? managements : queryManagements;
  const effectiveProjects = projects.length > 0 ? projects : queryProjects;

  useEffect(() => {
    if ((!onlyMyProjects && !onlyMyManagements) || !isConnectedCrm || !currentUser?.id) return;
    const userId = currentUser.id;
    let cancelled = false;
    const attempt = (triesLeft: number) => {
      void ideCrmClient.listProjectMembers().then(({ members: projectMemberList }) => {
        if (!cancelled) setProjectMembership({ userId, projectIds: new Set(projectMemberList.filter((member) => member.userId === userId).map((member) => member.projectId)), error: false });
      }).catch(() => {
        if (cancelled) return;
        if (triesLeft > 0) {
          setTimeout(() => { if (!cancelled) attempt(triesLeft - 1); }, 1200);
        } else {
          setProjectMembership({ userId, projectIds: null, error: true });
        }
      });
    };
    attempt(2);
    return () => { cancelled = true; };
  }, [onlyMyProjects, onlyMyManagements, isConnectedCrm, currentUser?.id, projects, membershipRetry]);

  const membershipForCurrentUser = projectMembership?.userId === currentUser?.id ? projectMembership : null;
  const membershipPending = (onlyMyProjects || onlyMyManagements) && isConnectedCrm && Boolean(currentUser?.id) && !membershipForCurrentUser;

  const myManagementIds = useMemo(() => {
    if (!currentUser?.id) return new Set<string>();
    const uid = currentUser.id;
    const ids = new Set<string>();
    for (const m of effectiveManagements) {
      const isDirectMember = Boolean(
        m.members?.some((mem) => mem.userId === uid || mem.user?.id === uid)
      );
      if (isDirectMember) {
        ids.add(m.id);
        continue;
      }
      const hasProject = effectiveProjects.some(
        (p) =>
          p.projectManagementId === m.id &&
          (membershipForCurrentUser?.projectIds?.has(p.id) ||
            p.members?.some((pm) => pm.userId === uid))
      );
      if (hasProject) {
        ids.add(m.id);
      }
    }
    return ids;
  }, [currentUser?.id, effectiveManagements, effectiveProjects, membershipForCurrentUser]);

  const visibleManagements = useMemo(() => {
    if (!onlyMyManagements || !isConnectedCrm || !currentUser?.id) return effectiveManagements;
    return effectiveManagements.filter((m) => myManagementIds.has(m.id));
  }, [onlyMyManagements, isConnectedCrm, currentUser?.id, effectiveManagements, myManagementIds]);

  const visibleProjects = useMemo(() => {
    if (!onlyMyProjects || !isConnectedCrm || !currentUser?.id) return effectiveProjects;
    const projectIds = membershipForCurrentUser?.projectIds;
    // Fail-open: verificação pendente/com erro mostra tudo, nunca lista
    // vazia por falha de checagem (banner avisa, dado não some)
    return projectIds ? effectiveProjects.filter((project) => projectIds.has(project.id)) : effectiveProjects;
  }, [onlyMyProjects, isConnectedCrm, currentUser?.id, effectiveProjects, membershipForCurrentUser]);

  function updateOnlyMyManagements(value: boolean) {
    setOnlyMyManagements(value);
    try { localStorage.setItem("gestor_only_my_managements", String(value)); } catch {}
  }

  function updateOnlyMyProjects(value: boolean) {
    setOnlyMyProjects(value);
    try { localStorage.setItem("gestor_only_my_projects", String(value)); } catch {}
  }

  function updateOnlyMyTasks(value: boolean) {
    setOnlyMyTasks(value);
    try { localStorage.setItem("gestor_only_my_tasks", String(value)); } catch {}
  }

  function updateOnlyMyTaskNotifications(value: boolean) {
    setOnlyMyTaskNotifications(value);
    try { localStorage.setItem("gestor_only_my_task_notifications", String(value)); } catch {}
  }

  function updateSidebarEnabled(value: boolean) {
    setIsSidebarEnabled(value);
    try { localStorage.setItem("gestor_sidebar_enabled", String(value)); } catch {}
    if (value) {
      setIsSidebarOpen(true);
      try { localStorage.setItem("gestor_sidebar_open", "true"); } catch {}
    }
  }

  function toggleSidebarOpen() {
    setIsSidebarOpen((prev) => {
      const next = !prev;
      try { localStorage.setItem("gestor_sidebar_open", String(next)); } catch {}
      return next;
    });
  }

  // Atalho de teclado: Ctrl+B ou Cmd+B para alternar a sidebar retrátil
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      const target = e.target as HTMLElement | null;
      const isEditing = target && (
        target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.isContentEditable
      );
      if (isEditing) return;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        if (!isSidebarEnabled) {
          updateSidebarEnabled(true);
        } else {
          toggleSidebarOpen();
        }
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isSidebarEnabled]);

  function handleSelectManagement(managementId: string | null) {
    setListSearch("");
    setSelectedManagementId(managementId);
    setSelectedProjectId(null); // Ao selecionar ou trocar de gestão, exibe os projetos da gestão (Nível 2)
    try {
      if (managementId) {
        localStorage.setItem("gestor_selected_management_id", managementId);
      } else {
        localStorage.removeItem("gestor_selected_management_id");
      }
      localStorage.removeItem("gestor_selected_project_id");
    } catch {}

    if (!isConnectedCrm) {
      setIsSyncingTasks(false);
      return;
    }

    const cached = managementId ? null : getCachedTasks(null);
    if (cached && cached.length > 0) {
      setTasks(cached);
      setIsSyncingTasks(false);
      void loadTasks(null, managementId, undefined, true);
    } else {
      void loadTasks(null, managementId, undefined, false);
    }
  }

  function handleSelectProject(projectId: string | null) {
    setListSearch("");
    setSelectedProjectId(projectId);
    try {
      if (projectId) {
        localStorage.setItem("gestor_selected_project_id", projectId);
      } else {
        localStorage.removeItem("gestor_selected_project_id");
      }
    } catch {}

    let resolvedManagementId = selectedManagementId;
    if (projectId) {
      const proj = effectiveProjects.find((p) => p.id === projectId);
      if (proj && proj.projectManagementId && proj.projectManagementId !== selectedManagementId) {
        resolvedManagementId = proj.projectManagementId;
        setSelectedManagementId(proj.projectManagementId);
        try {
          localStorage.setItem("gestor_selected_management_id", proj.projectManagementId);
        } catch {}
      }
    }

    if (!isConnectedCrm) {
      setIsSyncingTasks(false);
      return;
    }

    // Transição instantânea (0ms): se o projeto já está em cache, exibe imediatamente
    const cached = !projectId && resolvedManagementId ? null : getCachedTasks(projectId);
    if (cached && cached.length > 0) {
      setTasks(cached);
      setIsSyncingTasks(false);
      // Revalida em background sem tela preta / skeleton
      void loadTasks(projectId, resolvedManagementId, undefined, true);
    } else {
      setIsSyncingTasks(true);
      void loadTasks(projectId, resolvedManagementId, undefined, false);
    }
  }

  async function handleDisconnectCrm() {
    try {
      await ideCrmClient.logout();
    } catch {
      // O SDK limpa o token local mesmo quando o CRM está indisponível.
    }
    isConnectedCrmRef.current = false;
    setIsConnectedCrm(false);
    setIsSyncingTasks(false);
    setCurrentUser(null);
    setManagements([]);
    setSelectedManagementId(null);
    setProjects([]);
    setSelectedProjectId(null);
    setTasks([]);
    clearGestorCache();
    queryClient.clear();
    void clearOutboxQueue().catch(() => {});
    try {
      localStorage.removeItem("gestor_selected_management_id");
      localStorage.removeItem("gestor_selected_project_id");
    } catch {}
  }

  // Active selected task derived reactively from current tasks state
  const selectedTask = useMemo(() => {
    if (!selectedTaskId) return null;
    return tasks.find((t) => t.id === selectedTaskId || t.code === selectedTaskId) ?? null;
  }, [tasks, selectedTaskId]);

  const currentProject = useMemo(() => {
    if (!selectedProjectId) return null;
    return effectiveProjects.find((p) => p.id === selectedProjectId) ?? null;
  }, [effectiveProjects, selectedProjectId]);

  const currentManagement = useMemo(() => {
    if (selectedManagementId) {
      return effectiveManagements.find((m) => m.id === selectedManagementId) ?? null;
    }
    if (currentProject?.projectManagementId) {
      return effectiveManagements.find((m) => m.id === currentProject.projectManagementId) ?? null;
    }
    return null;
  }, [effectiveManagements, selectedManagementId, currentProject]);

  // Filtered tasks computation respeitando a Hierarquia: Gestão -> Projeto -> Filtros
  const filteredTasks = useMemo(() => {
    const filtered = tasks.filter((task) => {
      if (onlyMyTasks && (!currentUser?.id || !(task.assigneeIds ?? (task.assigneeId ? [task.assigneeId] : [])).includes(currentUser.id))) return false;
      // 1. Filtro por Projeto Ativo (só filtra quando os projetos já carregaram ou quando a tarefa já possui projectId correspondente)
      if (selectedProjectId && effectiveProjects.length > 0) {
        if (task.projectId && task.projectId !== selectedProjectId) {
          return false;
        }
      } else if (selectedManagementId && effectiveProjects.length > 0) {
        // Se estiver em "Todos os Projetos" de uma Gestão específica,
        // exibe apenas tarefas cujos projetos pertençam àquela gestão
        const allowedProjectIds = new Set(
          effectiveProjects
            .filter((p) => p.projectManagementId === selectedManagementId)
            .map((p) => p.id)
        );
        if (task.projectId && !allowedProjectIds.has(task.projectId)) {
          return false;
        }
      }

      if (filters.search) {
        const query = filters.search.toLowerCase();
        const matchesTitle = task.title.toLowerCase().includes(query);
        const matchesDesc = task.description?.toLowerCase().includes(query);
        const matchesCode = task.code?.toLowerCase().includes(query);
        if (!matchesTitle && !matchesDesc && !matchesCode) return false;
      }

      // Filtro de Status
      if (
        filters.status !== "Todos" &&
        normalizeTaskStatus(task.status) !== normalizeTaskStatus(filters.status)
      ) {
        return false;
      }
      if (filters.statuses && filters.statuses.length > 0) {
        if (!filters.statuses.includes(task.status)) {
          return false;
        }
      }

      // Filtro de Prioridade
      if (
        filters.priority !== "Todas" &&
        normalizeTaskPriority(task.priority) !== normalizeTaskPriority(filters.priority)
      ) {
        return false;
      }
      if (filters.priorities && filters.priorities.length > 0) {
        if (!filters.priorities.includes(task.priority)) {
          return false;
        }
      }

      // Filtro de Responsável
      if (filters.assignees && filters.assignees.length > 0) {
        const isUnassigned = !task.assignee || !task.assignee.trim();
        const matchesAssignee = isUnassigned
          ? filters.assignees.includes("unassigned")
          : filters.assignees.includes(task.assignee!);
        if (!matchesAssignee) return false;
      }

      // Filtro de Etiquetas
      if (filters.tags && filters.tags.length > 0) {
        const isUntagged =
          (!task.tag || !task.tag.trim()) &&
          (!task.tags || task.tags.length === 0);
        if (isUntagged) {
          if (!filters.tags.includes("untagged")) return false;
        } else {
          const taskTags = [task.tag, ...(task.tags || [])].filter(Boolean);
          const hasMatchingTag = taskTags.some((t) =>
            filters.tags!.includes(t!)
          );
          if (!hasMatchingTag) return false;
        }
      }

      // Filtro de Data de Vencimento
      if (filters.dueDateCategory && filters.dueDateCategory !== "all") {
        const todayStr = new Date(currentTime).toISOString().slice(0, 10);
        if (filters.dueDateCategory === "no_date") {
          if (task.dueDate) return false;
        } else if (filters.dueDateCategory === "has_date") {
          if (!task.dueDate) return false;
        } else if (filters.dueDateCategory === "overdue") {
          if (
            !task.dueDate ||
            task.dueDate.slice(0, 10) >= todayStr ||
            task.status === "CONCLUÍDO" ||
            task.status === "Concluído"
          ) {
            return false;
          }
        } else if (filters.dueDateCategory === "today") {
          if (!task.dueDate || task.dueDate.slice(0, 10) !== todayStr)
            return false;
        } else if (filters.dueDateCategory === "this_week") {
          if (!task.dueDate) return false;
          const taskDate = task.dueDate.slice(0, 10);
          const inSevenDays = new Date(currentTime + 7 * 86400000)
            .toISOString()
            .slice(0, 10);
          if (taskDate < todayStr || taskDate > inSevenDays) return false;
        }
      }

      // Filtro de Tipo de Tarefa
      if (filters.taskType && filters.taskType !== "all") {
        const subtasksCount = task.subtasks?.length ?? 0;
        if (filters.taskType === "with_subtasks" && subtasksCount === 0)
          return false;
        if (filters.taskType === "simple" && subtasksCount > 0) return false;
      }

      // Filtro de Tarefas Fechadas (ClickUp "Mostrar rapidamente tarefas fechadas")
      if (!showClosedTasks) {
        const canonical = normalizeTaskStatus(task.status);
        if (canonical === "CONCLUÍDO") return false;
      }

      return true;
    });

    return taskSort !== "none" ? sortTasks(filtered, taskSort) : filtered;
  }, [tasks, filters, selectedProjectId, selectedManagementId, effectiveProjects, showClosedTasks, currentTime, onlyMyTasks, currentUser, taskSort]);

  function generateTaskId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `task-${crypto.randomUUID()}`;
    }
    return `task-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
  }

  function generateTaskCode(): string {
    const num = nextCodeNumberRef.current++;
    return `IDE-${num}`;
  }

  // Task actions (Otimista + Sincronização com a API do IDE CRM quando conectado)
  function handleAddTask(
    data: Omit<Task, "id" | "createdAt" | "code"> & { code?: string }
  ) {
    const tempId = generateTaskId();
    const targetProjectId =
      selectedProjectId ||
      (selectedManagementId
        ? effectiveProjects.find((p) => p.projectManagementId === selectedManagementId)?.id
        : null) ||
      effectiveProjects[0]?.id;
    if (isConnectedCrm && !targetProjectId) {
      setSyncError("Selecione um projeto antes de criar uma tarefa no CRM.");
      return;
    }

    const activeUser = currentUser || getCachedSession();
    const defaultAssigneeId = data.assigneeId ?? (activeUser?.id || undefined);
    const defaultAssignee = data.assignee ?? (activeUser?.name || activeUser?.email || undefined);
    const defaultAssigneeAvatar = data.assigneeAvatar ?? (activeUser?.avatarUrl || undefined);
    const defaultAssigneeIds =
      data.assigneeIds && data.assigneeIds.length > 0
        ? data.assigneeIds
        : defaultAssigneeId
        ? [defaultAssigneeId]
        : undefined;

    const taskPayload = {
      ...data,
      assigneeId: defaultAssigneeId,
      assignee: defaultAssignee,
      assigneeAvatar: defaultAssigneeAvatar,
      assigneeIds: defaultAssigneeIds,
    };

    const newTask: Task = {
      ...taskPayload,
      id: tempId,
      code: data.code || generateTaskCode(),
      projectId: targetProjectId,
      createdAt: new Date().toISOString(),
    };
    setTasks((prev) => [newTask, ...prev]);
    addCachedTask(newTask);

    if (isConnectedCrm && targetProjectId) {
      const crmInput = mapGestorTaskToCrmCreateInput(taskPayload, targetProjectId);
      void ideCrmClient
        .createTask(crmInput)
        .then((res) => {
          if (res?.task) {
            const synced = mapCrmTaskToGestorTask(res.task, 0);
            const presentation = { itemType: newTask.itemType, customGroup: newTask.customGroup };
            setLocalTaskPresentation(synced.id, presentation);
            const finalTask = {
              ...synced,
              ...presentation,
              ...(res.task.assignees === undefined || (Array.isArray(res.task.assignees) && res.task.assignees.length === 0)
                ? {
                    assigneeId: newTask.assigneeId,
                    assignee: newTask.assignee,
                    assigneeAvatar: newTask.assigneeAvatar,
                    assigneeIds: newTask.assigneeIds,
                  }
                : {}),
              code: newTask.code,
            };
            setTasks((prev) =>
              prev.map((t) =>
                t.id === tempId ? finalTask : t
              )
            );
            removeCachedTask(tempId);
            addCachedTask(finalTask);

            // Se a API do CRM não atribuiu o responsável na resposta de criação, reforça via setTaskAssignees
            if (newTask.assigneeId && (!res.task.assignees || res.task.assignees.length === 0)) {
              void ideCrmClient.setTaskAssignees(res.task.id, [newTask.assigneeId]).catch(() => {});
            }

            void queryClient.invalidateQueries({ queryKey: ["tasks"] });
            void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
          }
        })
        .catch(() => {
          // Modo Local-First: mantém a tarefa localmente e enfileira no Outbox para sincronização automática
          void enqueueOutboxItem({
            type: "CREATE_TASK",
            tempTaskId: tempId,
            payload: mapGestorTaskToCrmCreateInput(taskPayload, targetProjectId),
          });
          setSyncError("Modo offline: tarefa gravada no dispositivo e será sincronizada assim que a conexão retornar.");
        });
    }
  }

  function handleUpdateTask(updatedTask: Task) {
    const previousTask = tasks.find((task) => task.id === updatedTask.id);
    const presentationChanged =
      previousTask &&
      (updatedTask.itemType !== previousTask.itemType ||
        updatedTask.customGroup !== previousTask.customGroup);
    if (presentationChanged) {
      setLocalTaskPresentation(updatedTask.id, {
        itemType: updatedTask.itemType,
        customGroup: updatedTask.customGroup,
      });
    }

    const version = (taskUpdateVersionsRef.current.get(updatedTask.id) ?? 0) + 1;
    taskUpdateVersionsRef.current.set(updatedTask.id, version);
    setTasks((prev) =>
      prev.map((t) => (t.id === updatedTask.id ? updatedTask : t))
    );
    updateCachedTask(updatedTask);

    if (isConnectedCrm && !updatedTask.id.startsWith("task-")) {
      const fullPayload = mapGestorTaskToCrmUpdateInput(updatedTask);
      const prevPayload = previousTask ? mapGestorTaskToCrmUpdateInput(previousTask) : null;
      const changedPayload: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(fullPayload)) {
        if (!prevPayload || JSON.stringify(prevPayload[key]) !== JSON.stringify(value)) {
          changedPayload[key] = value;
        }
      }
      if (previousTask?.startDate && !updatedTask.startDate) changedPayload.startDate = null;
      if (previousTask?.dueDate && !updatedTask.dueDate) changedPayload.dueDate = null;

      if (Object.keys(changedPayload).length === 0) {
        return;
      }

      const releasePending = trackPendingTask(updatedTask.id);
      void ideCrmClient
        .updateTask(updatedTask.id, changedPayload)
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ["tasks"] });
          void queryClient.invalidateQueries({ queryKey: queryKeys.task(updatedTask.id) });
        })
        .catch(() => {
          // Modo Local-First: mantém a alteração e enfileira no Outbox
          void enqueueOutboxItem({
            type: "UPDATE_TASK",
            taskId: updatedTask.id,
            payload: changedPayload,
          });
          setSyncError("Modo offline: alteração da tarefa gravada no dispositivo.");
        })
        .finally(releasePending);
    }
  }

  async function handleChangeAssignee(taskId: string, member: CrmProjectMember | null): Promise<boolean> {
    if (!isConnectedCrm || taskId.startsWith("task-")) return false;
    const releasePending = trackPendingTask(taskId);
    try {
      await ideCrmClient.setTaskAssignees(taskId, member ? [member.userId] : []);
      const existing = tasks.find((task) => task.id === taskId);
      const patch = {
        assigneeId: member?.userId,
        assigneeIds: member ? [member.userId] : [],
        assignee: member?.user.name || member?.user.email || undefined,
        assigneeAvatar: member?.user.avatarUrl || undefined,
      };
      setTasks((previous) => previous.map((task) => task.id === taskId ? { ...task, ...patch } : task));
      if (existing) updateCachedTask({ ...existing, ...patch });
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.task(taskId) });
      return true;
    } catch {
      setSyncError("Não foi possível salvar o responsável no CRM. Tente novamente.");
      return false;
    } finally {
      releasePending();
    }
  }

  function handleDeleteTask(id: string) {
    setTasks((prev) => prev.filter((t) => t.id !== id));
    removeCachedTask(id);
    if (selectedTaskId === id) {
      setSelectedTaskId(null);
      setIsModalOpen(false);
    }

    if (isConnectedCrm && !id.startsWith("task-")) {
      void ideCrmClient
        .deleteTask(id)
        .then(() => {
          removeLocalTaskPresentation(id);
          void queryClient.invalidateQueries({ queryKey: ["tasks"] });
          void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
        })
        .catch(() => {
          // Modo Local-First: mantém excluído localmente e agenda exclusão no CRM
          void enqueueOutboxItem({
            type: "DELETE_TASK",
            taskId: id,
          });
          removeLocalTaskPresentation(id);
        });
    }
  }

  function handleReorderTask(
    draggedTaskId: string,
    targetTaskId: string | null,
    targetStatus: TaskStatus,
    options?: { mode?: TaskDropMode; customGroup?: string }
  ) {
    const mode = options?.mode ?? "before";
    const preview = applyTaskDragAndDrop(tasks, {
      draggedTaskId,
      targetTaskId,
      targetStatus,
      mode,
      customGroup: options?.customGroup,
    });
    if (!preview.updatedDragged) return;

    const updatedDragged = preview.updatedDragged;
    if (options?.customGroup !== undefined || preview.changedParent) {
      setLocalTaskPresentation(updatedDragged.id, {
        itemType: updatedDragged.itemType,
        customGroup: updatedDragged.customGroup,
      });
    }

    setTasks((prev) => {
      const applied = applyTaskDragAndDrop(prev, {
        draggedTaskId,
        targetTaskId,
        targetStatus,
        mode,
        customGroup: options?.customGroup,
      });
      if (selectedProjectId || !selectedManagementId) {
        setCachedTasks(selectedProjectId, applied.nextTasks);
      }
      return applied.nextTasks;
    });

    if (
      isConnectedCrm &&
      !draggedTaskId.startsWith("task-") &&
      (preview.changedStatus || preview.changedParent)
    ) {
      const payload: Record<string, unknown> = {};
      if (preview.changedStatus) {
        payload.status = mapGestorTaskToCrmUpdateInput({ status: updatedDragged.status }).status;
      }
      if (preview.changedParent) {
        payload.parentTaskId = updatedDragged.parentTaskId ?? null;
      }
      const releasePending = trackPendingTask(draggedTaskId);
      void ideCrmClient
        .updateTask(draggedTaskId, payload)
        .catch(() =>
          setSyncError("Não foi possível salvar a movimentação no CRM. Atualize os dados para conferir.")
        )
        .finally(releasePending);
    }
  }

  function handleBatchReorderTask(
    draggedTaskIds: string[],
    targetTaskId: string | null,
    targetStatus: TaskStatus,
    options?: { mode?: TaskDropMode; customGroup?: string }
  ) {
    const mode = options?.mode ?? "before";
    const preview = applyBatchTaskDragAndDrop(tasks, {
      draggedTaskIds,
      targetTaskId,
      targetStatus,
      mode,
      customGroup: options?.customGroup,
    });
    if (preview.updatedTasks.length === 0) return;

    for (const movedTask of preview.updatedTasks) {
      if (options?.customGroup !== undefined || preview.changedParentIds.has(movedTask.id)) {
        setLocalTaskPresentation(movedTask.id, {
          itemType: movedTask.itemType,
          customGroup: movedTask.customGroup,
        });
      }
    }

    setTasks((prev) => {
      const applied = applyBatchTaskDragAndDrop(prev, {
        draggedTaskIds,
        targetTaskId,
        targetStatus,
        mode,
        customGroup: options?.customGroup,
      });
      if (selectedProjectId || !selectedManagementId) {
        setCachedTasks(selectedProjectId, applied.nextTasks);
      }
      return applied.nextTasks;
    });

    if (isConnectedCrm) {
      for (const movedTask of preview.updatedTasks) {
        if (movedTask.id.startsWith("task-")) continue;
        const statusChanged = preview.changedStatusIds.has(movedTask.id);
        const parentChanged = preview.changedParentIds.has(movedTask.id);
        if (!statusChanged && !parentChanged) continue;

        const payload: Record<string, unknown> = {};
        if (statusChanged) {
          payload.status = mapGestorTaskToCrmUpdateInput({ status: movedTask.status }).status;
        }
        if (parentChanged) {
          payload.parentTaskId = movedTask.parentTaskId ?? null;
        }
        const releasePending = trackPendingTask(movedTask.id);
        void ideCrmClient
          .updateTask(movedTask.id, payload)
          .then(() => {
            void queryClient.invalidateQueries({ queryKey: ["tasks"] });
          })
          .catch(() =>
            setSyncError("Não foi possível salvar a movimentação em lote no CRM. Atualize os dados para conferir.")
          )
          .finally(releasePending);
      }
    }
  }

  function handleUpdateTaskSubtasks(taskId: string, subtasks: Task["subtasks"]) {
    const previousTask = tasks.find((t) => t.id === taskId);
    setTasks((prev) => {
      const next = prev.map((t) =>
        t.id === taskId
          ? { ...t, subtasks, updatedAt: new Date().toISOString() }
          : t
      );
      if (selectedProjectId || !selectedManagementId) {
        setCachedTasks(selectedProjectId, next);
      }
      return next;
    });

    if (isConnectedCrm && !taskId.startsWith("task-") && subtasks) {
      const prevItems = previousTask?.subtasks ?? [];
      // Detecta criação de novo item
      if (subtasks.length > prevItems.length) {
        const added = subtasks.find(
          (item) => !prevItems.some((p) => p.id === item.id)
        );
        if (added) {
          void ideCrmClient
            .createChecklistItem(taskId, added.title)
            .then((res) => {
              if (res?.item?.id) {
                setTasks((prev) => {
                  const next = prev.map((t) =>
                    t.id === taskId
                      ? {
                          ...t,
                          subtasks: (t.subtasks ?? []).map((s) =>
                            s.id === added.id ? { ...s, id: res.item.id } : s
                          ),
                        }
                      : t
                  );
                  const updatedTarget = next.find((t) => t.id === taskId);
                  if (updatedTarget) updateCachedTask(updatedTarget);
                  void queryClient.invalidateQueries({ queryKey: queryKeys.taskChecklist(taskId) });
                  void queryClient.invalidateQueries({ queryKey: queryKeys.task(taskId) });
                  return next;
                });
              }
            })
            .catch(() => {
              void enqueueOutboxItem({
                type: "CREATE_CHECKLIST",
                taskId,
                payload: { title: added.title },
              });
              setSyncError("Modo offline: item de checklist gravado no dispositivo.");
            });
        }
      } else if (subtasks.length < prevItems.length) {
        const removed = prevItems.find(
          (p) => !subtasks.some((item) => item.id === p.id)
        );
        if (removed && !removed.id.startsWith("st-")) {
          void ideCrmClient
            .deleteChecklistItem(taskId, removed.id)
            .then(() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.taskChecklist(taskId) });
              void queryClient.invalidateQueries({ queryKey: queryKeys.task(taskId) });
            })
            .catch(() => {
              void enqueueOutboxItem({
                type: "DELETE_CHECKLIST",
                taskId,
                payload: { itemId: removed.id },
              });
            });
        }
      } else {
        const toggled = subtasks.find((item) => {
          const prev = prevItems.find((p) => p.id === item.id);
          return prev && (prev.completed !== item.completed || prev.title !== item.title);
        });
        if (toggled && !toggled.id.startsWith("st-")) {
          void ideCrmClient
            .updateChecklistItem(taskId, toggled.id, {
              completed: toggled.completed,
              title: toggled.title,
            })
            .then(() => {
              void queryClient.invalidateQueries({ queryKey: queryKeys.taskChecklist(taskId) });
              void queryClient.invalidateQueries({ queryKey: queryKeys.task(taskId) });
            })
            .catch(() => {
              void enqueueOutboxItem({
                type: "UPDATE_CHECKLIST",
                taskId,
                payload: {
                  itemId: toggled.id,
                  updates: { completed: toggled.completed, title: toggled.title },
                },
              });
            });
        }
      }
    }
  }

  function handleAddTaskComment(
    taskId: string,
    comment: NonNullable<Task["comments"]>[number]
  ) {
    setTasks((prev) => {
      const next = prev.map((t) =>
        t.id === taskId
          ? {
              ...t,
              comments: [...(t.comments ?? []), comment],
              updatedAt: new Date().toISOString(),
            }
          : t
      );
      const updatedTarget = next.find((t) => t.id === taskId);
      if (updatedTarget) updateCachedTask(updatedTarget);
      return next;
    });

    if (isConnectedCrm && !taskId.startsWith("task-")) {
      void ideCrmClient
        .createTaskComment(taskId, comment.content)
        .then((res) => {
          if (res?.comment) {
            setTasks((prev) => {
              const next = prev.map((t) =>
                t.id === taskId
                  ? {
                      ...t,
                      comments: (t.comments ?? []).map((c) =>
                        c.id === comment.id
                          ? {
                              ...c,
                              id: res.comment.id,
                              author:
                                res.comment.user?.name ||
                                res.comment.user?.email ||
                                c.author,
                              avatar: res.comment.user?.avatarUrl ?? c.avatar,
                              createdAt: res.comment.createdAt || c.createdAt,
                            }
                          : c
                      ),
                    }
                  : t
              );
              const updatedTarget = next.find((t) => t.id === taskId);
              if (updatedTarget) updateCachedTask(updatedTarget);
              void queryClient.invalidateQueries({ queryKey: queryKeys.taskComments(taskId) });
              void queryClient.invalidateQueries({ queryKey: queryKeys.task(taskId) });
              return next;
            });
          }
        })
        .catch(() => {
          // Modo Local-First: mantém o comentário na tela e enfileira no Outbox
          void enqueueOutboxItem({
            type: "CREATE_COMMENT",
            taskId,
            payload: { content: comment.content },
          });
          setSyncError("Modo offline: comentário gravado localmente no dispositivo.");
        });
    }
  }

  function handleSaveFromModal(
    taskData: Omit<Task, "id" | "createdAt" | "code"> & {
      id?: string;
      code?: string;
    }
  ) {
    if (taskData.id) {
      const t = tasks.find((task) => task.id === taskData.id);
      if (t) {
        const merged: Task = {
            ...t,
            title: taskData.title,
            subtitle: taskData.subtitle ?? t.subtitle,
            description: taskData.description,
            status: taskData.status,
            priority: taskData.priority,
            startDate: taskData.startDate,
            dueDate: taskData.dueDate,
            tag: taskData.tag,
            tags: taskData.tags ?? t.tags,
            itemType: taskData.itemType !== undefined ? taskData.itemType : t.itemType,
            parentTaskId: taskData.parentTaskId !== undefined ? taskData.parentTaskId : t.parentTaskId,
            estimate: taskData.estimate,
            projectId: taskData.projectId ?? t.projectId,
            projectName: taskData.projectName ?? t.projectName,
            assigneeId: taskData.assigneeId !== undefined ? taskData.assigneeId : t.assigneeId,
            assigneeIds: taskData.assigneeIds !== undefined ? taskData.assigneeIds : t.assigneeIds,
            assignee: taskData.assignee ?? t.assignee,
            assigneeAvatar: taskData.assigneeAvatar ?? t.assigneeAvatar,
            coverUrl: taskData.coverUrl !== undefined ? taskData.coverUrl : t.coverUrl,
            icon: taskData.icon !== undefined ? taskData.icon : t.icon,
            subtasks: taskData.subtasks ?? t.subtasks ?? [],
            comments: taskData.comments ?? t.comments ?? [],
            updatedAt: new Date().toISOString(),
        };
        handleUpdateTask(merged);
      }
    } else {
      handleAddTask(taskData);
    }
    setIsModalOpen(false);
  }

  const canWriteProjects = canPerformProjectAction(
    currentUser,
    isConnectedCrm,
    "projects.write"
  );

  const canManageProjectMembers =
    canPerformProjectAction(currentUser, isConnectedCrm, "projects.members") ||
    canPerformProjectAction(currentUser, isConnectedCrm, "projects.write") ||
    !isConnectedCrm;

  function handleOpenNewTask(initialStatus: TaskStatus = "PENDENTE") {
    if (!canWriteProjects) return;
    isModalDirtyRef.current = false;
    setHasModalRemoteConflict(false);
    setSelectedTaskId(null);
    setModalInitialStatus(initialStatus);
    setIsModalOpen(true);
  }

  function handleOpenDetails(task: Task) {
    isModalDirtyRef.current = false;
    setHasModalRemoteConflict(false);
    setSelectedTaskId(task.id);
    setIsModalOpen(true);
  }

  function handleSelectTaskFromNotification(task: Task) {
    if (task.projectId && task.projectId !== selectedProjectId) {
      handleSelectProject(task.projectId);
    }
    handleOpenDetails(task);
  }

  const activeProjectMembers = useMemo<CrmProjectMember[]>(() => {
    if (queryProjectMembers && queryProjectMembers.length > 0) {
      return queryProjectMembers;
    }
    if (projectMembers?.projectId && projectMembers.projectId === selectedProjectId) {
      return projectMembers.members;
    }
    return [];
  }, [queryProjectMembers, projectMembers, selectedProjectId]);

  // Estados locais para mutações otimistas de membros do projeto
  const [projectRoleOverrides, setProjectRoleOverrides] = useState<Map<string, CanonicalMemberRole>>(
    () => new Map()
  );
  const [projectRemovedUserIds, setProjectRemovedUserIds] = useState<Set<string>>(
    () => new Set()
  );
  const [projectAddedMembers, setProjectAddedMembers] = useState<TeamMemberItem[]>([]);
  const [prevSelectedProjectId, setPrevSelectedProjectId] = useState(selectedProjectId);

  if (selectedProjectId !== prevSelectedProjectId) {
    setPrevSelectedProjectId(selectedProjectId);
    setProjectRoleOverrides(new Map());
    setProjectRemovedUserIds(new Set());
    setProjectAddedMembers([]);
  }

  const projectDialogMembers = useMemo<TeamMemberItem[]>(() => {
    const byUserId = new Map<string, TeamMemberItem>();
    for (const m of activeProjectMembers) {
      const uid = m.userId || m.user?.id;
      if (!uid || projectRemovedUserIds.has(uid)) continue;
      byUserId.set(uid, {
        userId: uid,
        name: m.user?.name,
        email: m.user?.email,
        avatarUrl: m.user?.avatarUrl,
        role: projectRoleOverrides.get(uid) ?? m.role,
      });
    }
    for (const m of currentProject?.members ?? []) {
      const uid = m.userId ?? m.user?.id;
      if (!uid || projectRemovedUserIds.has(uid) || byUserId.has(uid)) continue;
      byUserId.set(uid, {
        userId: uid,
        name: m.user?.name,
        email: m.user?.email,
        avatarUrl: m.user?.avatarUrl,
        role: projectRoleOverrides.get(uid) ?? m.role,
      });
    }
    for (const m of projectAddedMembers) {
      if (!projectRemovedUserIds.has(m.userId) && !byUserId.has(m.userId)) {
        byUserId.set(m.userId, {
          ...m,
          role: projectRoleOverrides.get(m.userId) ?? m.role,
        });
      }
    }
    return Array.from(byUserId.values());
  }, [activeProjectMembers, currentProject, projectRemovedUserIds, projectRoleOverrides, projectAddedMembers]);

  const effectiveCanManageProjectMembers = useMemo(() => {
    return (
      canManageProjectMembers ||
      canWriteProjects ||
      !isConnectedCrm ||
      projectDialogMembers.some(
        (m) =>
          (Boolean(currentUser?.id && m.userId === currentUser.id) ||
            Boolean(currentUser?.email && m.email && m.email.toLowerCase() === currentUser.email.toLowerCase())) &&
          (normalizeMemberRole(m.role) === "manager" || normalizeMemberRole(m.role) === "editor")
      )
    );
  }, [canManageProjectMembers, canWriteProjects, isConnectedCrm, projectDialogMembers, currentUser]);

  async function handleUpdateProjectMemberRole(member: TeamMemberItem, newRole: CanonicalMemberRole) {
    setProjectRoleOverrides((prev) => new Map(prev).set(member.userId, newRole));
    if (!selectedProjectId || !isConnectedCrm) return;
    try {
      await ideCrmClient.updateProjectMemberRole(selectedProjectId, member.userId, newRole);
      setProjectMembers((prev) => {
        if (!prev || prev.projectId !== selectedProjectId) return prev;
        return {
          ...prev,
          members: prev.members.map((m) =>
            m.userId === member.userId ? { ...m, role: newRole } : m
          ),
        };
      });
      void ideCrmClient.listProjectMembers(selectedProjectId).then((res) => {
        setProjectMembers({ projectId: selectedProjectId, members: res.members });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao alterar papel do integrante.";
      setSyncError(msg);
      setProjectRoleOverrides((prev) => {
        const next = new Map(prev);
        next.delete(member.userId);
        return next;
      });
      throw err;
    }
  }

  async function handleRemoveProjectMember(member: TeamMemberItem) {
    setProjectRemovedUserIds((prev) => new Set([...prev, member.userId]));
    if (!selectedProjectId || !isConnectedCrm) return;
    try {
      await ideCrmClient.removeProjectMember(selectedProjectId, member.userId);
      setProjectMembers((prev) => {
        if (!prev || prev.projectId !== selectedProjectId) return prev;
        return {
          ...prev,
          members: prev.members.filter((m) => m.userId !== member.userId),
        };
      });
      void ideCrmClient.listProjectMembers(selectedProjectId).then((res) => {
        setProjectMembers({ projectId: selectedProjectId, members: res.members });
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao remover integrante do projeto.";
      setSyncError(msg);
      setProjectRemovedUserIds((prev) => {
        const next = new Set(prev);
        next.delete(member.userId);
        return next;
      });
      throw err;
    }
  }

  async function handleAddProjectMember(data: {
    emailOrId: string;
    role: CanonicalMemberRole;
    user?: TeamMemberItem;
  }) {
    const isEmail = data.emailOrId.includes("@");
    const targetUserId = data.user?.userId || (!isEmail ? data.emailOrId : undefined);
    const targetEmail = data.user?.email || (isEmail ? data.emailOrId : undefined);

    const tempMember: TeamMemberItem = {
      userId: targetUserId || `temp-${Date.now()}`,
      name: data.user?.name || (targetEmail ? targetEmail.split("@")[0] : data.emailOrId),
      email: targetEmail || (isEmail ? data.emailOrId : null),
      avatarUrl: data.user?.avatarUrl || null,
      role: data.role,
    };
    setProjectAddedMembers((prev) => [...prev, tempMember]);
    if (!selectedProjectId || !isConnectedCrm) return;
    try {
      await ideCrmClient.addProjectMember(selectedProjectId, {
        email: targetEmail,
        userId: targetUserId,
        role: data.role,
      });
      const res = await ideCrmClient.listProjectMembers(selectedProjectId);
      setProjectMembers({ projectId: selectedProjectId, members: res.members });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao adicionar integrante ao projeto.";
      setSyncError(msg);
      throw err;
    }
  }

  // Consolidação de todos os usuários conhecidos da empresa para sugestões inteligentes
  const allKnownUsers = useMemo<TeamMemberItem[]>(() => {
    const byId = new Map<string, TeamMemberItem>();

    if (currentUser?.id) {
      byId.set(currentUser.id, {
        userId: currentUser.id,
        name: currentUser.name,
        email: currentUser.email,
        avatarUrl: currentUser.avatarUrl,
        role: currentUser.role || "manager",
      });
    }

    for (const mem of projectMembers?.members ?? []) {
      const uid = mem.userId || mem.user?.id;
      if (!uid) continue;
      if (!byId.has(uid) || (!byId.get(uid)?.name && mem.user?.name)) {
        byId.set(uid, {
          userId: uid,
          name: mem.user?.name,
          email: mem.user?.email,
          avatarUrl: mem.user?.avatarUrl,
          role: mem.role,
        });
      }
    }

    for (const m of managements) {
      for (const mem of m.members ?? []) {
        const uid = mem.userId || mem.user?.id;
        if (!uid) continue;
        if (!byId.has(uid) || (!byId.get(uid)?.name && mem.user?.name)) {
          byId.set(uid, {
            userId: uid,
            name: mem.user?.name,
            email: mem.user?.email,
            avatarUrl: mem.user?.avatarUrl,
            role: mem.role,
          });
        }
      }
    }

    for (const p of projects) {
      for (const mem of p.members ?? []) {
        const uid = mem.userId || mem.user?.id;
        if (!uid) continue;
        if (!byId.has(uid) || (!byId.get(uid)?.name && mem.user?.name)) {
          byId.set(uid, {
            userId: uid,
            name: mem.user?.name,
            email: mem.user?.email,
            avatarUrl: mem.user?.avatarUrl,
            role: mem.role,
          });
        }
      }
    }

    for (const t of tasks) {
      if (t.assigneeId && !byId.has(t.assigneeId)) {
        byId.set(t.assigneeId, {
          userId: t.assigneeId,
          name: t.assignee,
          avatarUrl: t.assigneeAvatar,
          role: "editor",
        });
      }
    }

    return Array.from(byId.values());
  }, [currentUser, projectMembers, managements, projects, tasks]);

  const activeDialogManagement = useMemo(() => {
    if (!managementForMembersDialog) return null;
    return (
      managements.find((m) => m.id === managementForMembersDialog.id) ??
      managementForMembersDialog
    );
  }, [managementForMembersDialog, managements]);

  const dialogManagementMembers = useMemo<TeamMemberItem[]>(() => {
    if (!activeDialogManagement) return [];
    return (activeDialogManagement.members ?? [])
      .map((m) => {
        const uid = m.userId || m.user?.id || "";
        const fallback = allKnownUsers.find((u) => u.userId === uid);
        return {
          userId: uid,
          name: m.user?.name || fallback?.name,
          email: m.user?.email || fallback?.email,
          avatarUrl: m.user?.avatarUrl || fallback?.avatarUrl,
          role: m.role || "editor",
        };
      })
      .filter((m) => Boolean(m.userId));
  }, [activeDialogManagement, allKnownUsers]);

  async function handleAddManagementMemberFromDialog(data: {
    emailOrId: string;
    role: CanonicalMemberRole;
    user?: TeamMemberItem;
  }) {
    if (!activeDialogManagement) return;
    const mgmtId = activeDialogManagement.id;
    const isEmail = data.emailOrId.includes("@");
    const targetUserId = data.user?.userId || (!isEmail ? data.emailOrId : undefined);
    const targetEmail = data.user?.email || (isEmail ? data.emailOrId : undefined);

    const tempMember = {
      userId: targetUserId || `temp-${Date.now()}`,
      role: data.role,
      user: {
        id: targetUserId || `temp-${Date.now()}`,
        name: data.user?.name || (targetEmail ? targetEmail.split("@")[0] : data.emailOrId),
        email: targetEmail || data.emailOrId,
        avatarUrl: data.user?.avatarUrl || null,
      },
    };

    setManagements((prev) =>
      prev.map((m) => {
        if (m.id !== mgmtId) return m;
        const currentMembers = m.members ?? [];
        return {
          ...m,
          members: [
            ...currentMembers.filter((mem) => mem.userId !== tempMember.userId),
            tempMember,
          ],
          _count: {
            ...m._count,
            members: (m._count?.members ?? currentMembers.length) + 1,
          },
        };
      })
    );

    if (isConnectedCrm) {
      try {
        await ideCrmClient.addManagementMember(mgmtId, {
          email: targetEmail,
          userId: targetUserId,
          role: data.role,
        });
        void syncWithIdeCrm(selectedProjectId, selectedManagementId);
      } catch (err) {
        console.warn("Erro ao adicionar integrante da gestão no CRM:", err);
        throw err;
      }
    }
  }

  async function handleUpdateManagementMemberRoleFromDialog(
    member: TeamMemberItem,
    newRole: CanonicalMemberRole
  ) {
    if (!activeDialogManagement) return;
    const mgmtId = activeDialogManagement.id;
    setManagements((prev) =>
      prev.map((m) => {
        if (m.id !== mgmtId) return m;
        return {
          ...m,
          members: (m.members ?? []).map((mem) =>
            mem.userId === member.userId ? { ...mem, role: newRole } : mem
          ),
        };
      })
    );
    if (isConnectedCrm) {
      try {
        await ideCrmClient.updateManagementMemberRole(mgmtId, member.userId, newRole);
        void syncWithIdeCrm(selectedProjectId, selectedManagementId);
      } catch (err) {
        console.warn("Erro ao atualizar papel do integrante no CRM:", err);
        throw err;
      }
    }
  }

  async function handleRemoveManagementMemberFromDialog(member: TeamMemberItem) {
    if (!activeDialogManagement) return;
    const mgmtId = activeDialogManagement.id;
    setManagements((prev) =>
      prev.map((m) => {
        if (m.id !== mgmtId) return m;
        return {
          ...m,
          members: (m.members ?? []).filter((mem) => mem.userId !== member.userId),
          _count: {
            ...m._count,
            members: Math.max(0, (m._count?.members ?? 1) - 1),
          },
        };
      })
    );
    if (isConnectedCrm) {
      try {
        await ideCrmClient.removeManagementMember(mgmtId, member.userId);
        void syncWithIdeCrm(selectedProjectId, selectedManagementId);
      } catch (err) {
        console.warn("Erro ao remover integrante da gestão no CRM:", err);
        throw err;
      }
    }
  }

  const handleUpdateProject = useCallback(async (updates: {
    description?: string;
    status?: string;
    priority?: string;
    name?: string;
    dueDate?: string | null;
    visibility?: string;
  }) => {
    if (!currentProject) return;
    setProjects((prev) =>
      prev.map((p) => (p.id === currentProject.id ? { ...p, ...updates } : p))
    );
    if (isConnectedCrm) {
      try {
        await ideCrmClient.updateProject(currentProject.id, updates);
      } catch (err) {
        console.warn("Não foi possível atualizar o projeto no CRM:", err);
      }
    }
  }, [currentProject, isConnectedCrm]);

  async function handleUpdateManagementById(
    managementId: string,
    updates: {
      name?: string;
      description?: string;
      color?: string;
      coverPath?: string | null;
      visibility?: string;
      status?: string;
    }
  ) {
    setManagements((prev) =>
      prev.map((m) => (m.id === managementId ? { ...m, ...updates } : m))
    );
    if (isConnectedCrm) {
      try {
        await ideCrmClient.updateManagement(managementId, updates);
      } catch (err) {
        console.warn("Não foi possível atualizar a gestão no CRM:", err);
      }
    }
  }

  async function handleDeleteManagementById(managementId: string) {
    setManagements((prev) => prev.filter((m) => m.id !== managementId));
    setProjects((prev) => prev.filter((p) => p.projectManagementId !== managementId));
    if (selectedManagementId === managementId) {
      handleSelectManagement(null);
    }
    if (isConnectedCrm) {
      try {
        await ideCrmClient.deleteManagement(managementId);
      } catch (err) {
        console.warn("Não foi possível excluir a gestão no CRM:", err);
      }
    }
  }

  async function handleLeaveManagementById(managementId: string) {
    if (!currentUser?.id) return;
    const uid = currentUser.id;
    setManagements((prev) =>
      prev.map((m) => {
        if (m.id !== managementId) return m;
        return {
          ...m,
          members: (m.members || []).filter((mem) => mem.userId !== uid),
        };
      })
    );
    if (isConnectedCrm) {
      try {
        await ideCrmClient.removeManagementMember(managementId, uid);
        void syncWithIdeCrm(selectedProjectId, selectedManagementId);
      } catch (err) {
        console.warn("Não foi possível sair da gestão no CRM:", err);
      }
    }
  }

  async function handleUpdateProjectById(
    projectId: string,
    updates: {
      name?: string;
      description?: string;
      color?: string;
      coverPath?: string | null;
      status?: string;
      visibility?: string;
      priority?: string;
      dueDate?: string | null;
    }
  ) {
    setProjects((prev) =>
      prev.map((p) => (p.id === projectId ? { ...p, ...updates } : p))
    );
    if (isConnectedCrm) {
      try {
        await ideCrmClient.updateProject(projectId, updates);
      } catch (err) {
        console.warn("Não foi possível atualizar o projeto no CRM:", err);
      }
    }
  }

  async function handleDeleteProjectById(projectId: string) {
    setProjects((prev) => prev.filter((p) => p.id !== projectId));
    setTasks((prev) => prev.filter((t) => t.projectId !== projectId));
    if (selectedProjectId === projectId) {
      handleSelectProject(null);
    }
    if (isConnectedCrm) {
      try {
        await ideCrmClient.deleteProject(projectId);
      } catch (err) {
        console.warn("Não foi possível excluir o projeto no CRM:", err);
      }
    }
  }

  async function handleLeaveProjectById(projectId: string) {
    if (!currentUser?.id) return;
    const uid = currentUser.id;
    setProjects((prev) =>
      prev.map((p) => {
        if (p.id !== projectId) return p;
        return {
          ...p,
          members: (p.members || []).filter((mem) => mem.userId !== uid),
        };
      })
    );
    if (isConnectedCrm) {
      try {
        await ideCrmClient.removeProjectMember(projectId, uid);
        void syncWithIdeCrm(selectedProjectId, selectedManagementId);
      } catch (err) {
        console.warn("Não foi possível sair do projeto no CRM:", err);
      }
    }
  }

  function handleClearFilters() {
    updateOnlyMyTasks(false);
    setFilters({
      search: "",
      status: "Todos",
      priority: "Todas",
      statuses: [],
      assignees: [],
      priorities: [],
      tags: [],
      dueDateCategory: "all",
      taskType: "all",
    });
  }

  const isFiltered = Boolean(
    onlyMyTasks || filters.search ||
      filters.status !== "Todos" ||
      filters.priority !== "Todas" ||
      (filters.statuses && filters.statuses.length > 0) ||
      (filters.assignees && filters.assignees.length > 0) ||
      (filters.priorities && filters.priorities.length > 0) ||
      (filters.tags && filters.tags.length > 0) ||
      (filters.dueDateCategory && filters.dueDateCategory !== "all") ||
      (filters.taskType && filters.taskType !== "all")
  );

  if (isBootstrapping) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-background text-foreground">
        <div className="flex flex-col items-center gap-3">
          <div className="size-6 animate-spin rounded-full border-2 border-primary border-t-transparent" />
          <p className="text-sm text-muted-foreground">Verificando sessão com o IDE CRM...</p>
        </div>
      </div>
    );
  }

  if (!isConnectedCrm) {
    return (
      <CrmLoginView
        isApiReachable={isApiReachable}
        onSuccessConnect={async () => {
          await syncWithIdeCrm(selectedProjectId, selectedManagementId);
        }}
      />
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-background text-foreground">
      {/* Sidebar Retrátil (quando ativada em Preferências ou via Ctrl+B) */}
      {isSidebarEnabled && (
        <Sidebar
          isOpen={isSidebarOpen}
          onClose={() => setIsSidebarOpen(false)}
          onToggle={toggleSidebarOpen}
          managements={effectiveManagements}
          selectedManagementId={selectedManagementId}
          onSelectManagement={(id) => {
            handleSelectManagement(id);
            if (isSecondaryPage) router.push("/");
          }}
          projects={effectiveProjects}
          selectedProjectId={selectedProjectId}
          onSelectProject={(id) => {
            handleSelectProject(id);
            if (isSecondaryPage) router.push("/");
          }}
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          isConnectedCrm={isConnectedCrm}
          onOpenCrmModal={() => setIsCrmModalOpen(true)}
          onHome={() => {
            handleSelectManagement(null);
            handleSelectProject(null);
            if (isSecondaryPage) router.push("/");
          }}
          canWrite={canWriteProjects}
          onCreateProject={() => setIsNewProjectOpen(true)}
          onCreateManagement={() => setIsNewManagementOpen(true)}
        />
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-h-0 min-w-0 h-full overflow-hidden pb-16 md:pb-0">
        <AppHeader
          isSidebarEnabled={isSidebarEnabled}
          onSidebarEnabledChange={updateSidebarEnabled}
          isSidebarOpen={isSidebarOpen}
          onToggleSidebar={toggleSidebarOpen}
          isProjectPage={isSecondaryPage}
          isCalendarPage={isCalendarPage}
          onOpenNewEvent={() => openCreateDialog()}
          canCreateCalendarEvent={canCreateCalendarEvent}
          onHome={() => { if (isSecondaryPage) router.push("/"); }}
          managements={effectiveManagements}
          selectableManagements={visibleManagements}
          projects={effectiveProjects}
          selectableProjects={visibleProjects}
          onlyMyManagements={onlyMyManagements}
          onOnlyMyManagementsChange={updateOnlyMyManagements}
          onlyMyProjects={onlyMyProjects}
          onOnlyMyProjectsChange={updateOnlyMyProjects}
          onlyMyTasks={onlyMyTasks}
          onOnlyMyTasksChange={updateOnlyMyTasks}
          onlyMyTaskNotifications={onlyMyTaskNotifications}
          onOnlyMyTaskNotificationsChange={updateOnlyMyTaskNotifications}
          onSelectTaskFromNotification={handleSelectTaskFromNotification}
          currentManagementName={currentManagement?.name}
          currentProjectName={currentProject?.name}
          selectedManagementId={selectedManagementId}
          selectedProjectId={selectedProjectId}
          onSelectManagement={(id) => { handleSelectManagement(id); if (isSecondaryPage) router.push("/"); }}
          onSelectProject={(id) => { handleSelectProject(id); if (isSecondaryPage) router.push("/"); }}
          viewMode={viewMode}
          onViewModeChange={handleViewModeChange}
          filters={filters}
          onFilterChange={(next) => { setFilters(next); if (isSecondaryPage) router.push("/"); }}
          onOpenNewTaskModal={() => handleOpenNewTask("PENDENTE")}
          listSearch={listSearch}
          onListSearchChange={(value) => { setListSearch(value); if (isSecondaryPage) router.push("/"); }}
          listDisplayMode={selectedManagementId ? projectViewMode : managementViewMode}
          onListDisplayModeChange={selectedManagementId ? handleProjectViewModeChange : setManagementViewMode}
          cardColumns={cardColumns}
          onCardColumnsChange={handleCardColumnsChange}
          managementSort={managementSort}
          onManagementSortChange={handleManagementSortChange}
          managementFilters={managementFilters}
          onManagementFiltersChange={handleManagementFiltersChange}
          managementGroupBy={managementGroupBy}
          onManagementGroupByChange={handleManagementGroupByChange}
          projectSort={projectSort}
          onProjectSortChange={handleProjectSortChange}
          projectFilters={projectFilters}
          onProjectFiltersChange={handleProjectFiltersChange}
          projectGroupBy={projectGroupBy}
          onProjectGroupByChange={handleProjectGroupByChange}
          taskSort={taskSort}
          onTaskSortChange={handleTaskSortChange}
          onResetManagementSettings={handleResetManagementSettings}
          onResetProjectSettings={handleResetProjectSettings}
          listFilter={selectedManagementId ? projectStatus : managementVisibility}
          onListFilterChange={selectedManagementId ? setProjectStatus : setManagementVisibility}
          onOpenNewProject={() => setIsNewProjectOpen(true)}
          onOpenNewManagement={() => setIsNewManagementOpen(true)}
          groupBy={groupBy}
          onGroupByChange={setGroupBy}
          tasks={tasks}
          currentUser={currentUser}
          onLogout={() => void handleDisconnectCrm()}
          subtaskMode={subtaskMode}
          onSubtaskModeChange={setSubtaskMode}
          showClosedTasks={showClosedTasks}
          onToggleShowClosedTasks={setShowClosedTasks}
          onOpenFieldsModal={() => setIsFieldsModalOpen(true)}
          canWrite={canWriteProjects}
          projectMembersCount={projectDialogMembers.length}
          onOpenProjectMembers={
            selectedProjectId ? () => setIsProjectMembersOpen(true) : undefined
          }
          onRefreshSync={() => void syncWithIdeCrm(selectedProjectId, selectedManagementId)}
          isSyncing={isSyncingTasks}
        />

        {/* View Content */}
        {isNewProjectOpen && <NewProjectDialog
          open={isNewProjectOpen}
          onOpenChange={setIsNewProjectOpen}
          managements={effectiveManagements}
          selectedManagementId={selectedManagementId}
          connected={isConnectedCrm}
          currentUser={currentUser}
          onCreated={async (newProj) => {
            const mgmtId = newProj?.projectManagementId ?? selectedManagementId;
            const projId = newProj?.id ?? null;
            if (projId) {
              handleSelectProject(projId);
            }
            await syncWithIdeCrm(projId, mgmtId);
          }}
        />}
        {isNewManagementOpen && <NewManagementDialog
          onClose={() => setIsNewManagementOpen(false)}
          connected={isConnectedCrm}
          currentUser={currentUser}
          onCreated={async (newMgmt) => {
            const mgmtId = newMgmt?.id ?? null;
            if (mgmtId) {
              handleSelectManagement(mgmtId);
            }
            await syncWithIdeCrm(null, mgmtId);
          }}
        />}
        <main
          className={cn(
            "min-h-0 min-w-0 flex-1 overflow-y-auto overflow-x-hidden",
            !isSecondaryPage && selectedProjectId && viewMode === "table" ? "px-3 pt-3 pb-6" : "p-4 md:p-5"
          )}
        >
          {syncError && (
            <div role="alert" className="mb-4 rounded-md border border-destructive bg-card p-3 text-sm text-destructive">
              {syncError}
              <button type="button" className="ml-2 underline" onClick={() => void syncWithIdeCrm(selectedProjectId, selectedManagementId)}>
                Atualizar dados
              </button>
            </div>
          )}
          {!isSecondaryPage && (onlyMyProjects || onlyMyManagements) && membershipForCurrentUser?.error && (
            <div role="alert" className="mb-4 rounded-md border border-destructive bg-card p-3 text-sm text-destructive">
              Não foi possível verificar suas gestões e projetos. <button type="button" className="underline" onClick={() => setMembershipRetry((value) => value + 1)}>Tentar novamente</button>
            </div>
          )}
          {isSecondaryPage ? (
            children
          ) : isBootstrapping ? (
            <TaskTableSkeleton />
          ) : selectedManagementId === null ? (
            /* Nível 1: Cards de Todas as Gestões */
            <ManagementsGridView
              search={listSearch}
              onSearchChange={setListSearch}
              visibilityFilter={managementVisibility}
              onVisibilityFilterChange={setManagementVisibility}
              viewMode={managementViewMode}
              onViewModeChange={setManagementViewMode}
              cardColumns={cardColumns}
              onCardColumnsChange={handleCardColumnsChange}
              sortOption={managementSort}
              onSortOptionChange={handleManagementSortChange}
              filters={managementFilters}
              onFiltersChange={handleManagementFiltersChange}
              groupBy={managementGroupBy}
              onGroupByChange={handleManagementGroupByChange}
              onResetSettings={handleResetManagementSettings}
              managements={visibleManagements}
              onSelectManagement={(id) => handleSelectManagement(id)}
              canWrite={canWriteProjects}
              canManageMembers={canManageProjectMembers}
              currentUserId={currentUser?.id}
              onCreateManagement={() => setIsNewManagementOpen(true)}
              onUpdateManagement={handleUpdateManagementById}
              onDeleteManagement={handleDeleteManagementById}
              onLeaveManagement={handleLeaveManagementById}
              onOpenMembers={(mgmt) => setManagementForMembersDialog(mgmt)}
            />
          ) : selectedManagementId && membershipPending ? (
            <p role="status" className="text-sm text-muted-foreground">Carregando seus projetos...</p>
          ) : selectedManagementId && onlyMyManagements && isConnectedCrm && !myManagementIds.has(selectedManagementId) ? (
            <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
              Esta gestão não está entre as suas gestões. <button type="button" className="text-primary underline" onClick={() => updateOnlyMyManagements(false)}>Ver todas as gestões</button>
            </div>
          ) : selectedManagementId && onlyMyProjects && membershipForCurrentUser?.error ? null
          : selectedProjectId && onlyMyProjects && isConnectedCrm && membershipForCurrentUser?.projectIds && !membershipForCurrentUser.projectIds.has(selectedProjectId) ? (
            <div className="rounded-lg border border-border bg-card p-4 text-sm text-muted-foreground">
              Este projeto não está entre os seus projetos. <button type="button" className="text-primary underline" onClick={() => updateOnlyMyProjects(false)}>Ver todos os projetos</button>
            </div>
          ) : selectedProjectId === null && currentManagement ? (
            /* Nível 2: Cards dos Projetos da Gestão Selecionada */
            <ManagementProjectsView
              search={listSearch}
              statusFilter={projectStatus}
              viewMode={projectViewMode}
              onViewModeChange={handleProjectViewModeChange}
              cardColumns={cardColumns}
              onCardColumnsChange={handleCardColumnsChange}
              sortOption={projectSort}
              onSortOptionChange={handleProjectSortChange}
              filters={projectFilters}
              onFiltersChange={handleProjectFiltersChange}
              groupBy={projectGroupBy}
              onGroupByChange={handleProjectGroupByChange}
              onResetSettings={handleResetProjectSettings}
              management={currentManagement}
              projects={visibleProjects}
              tasks={tasks}
              availableUsers={allKnownUsers}
              currentUserId={currentUser?.id}
              currentUserEmail={currentUser?.email}
              isConnectedCrm={isConnectedCrm}
              canWrite={canWriteProjects}
              canManageMembers={canManageProjectMembers}
              onCreateProject={() => setIsNewProjectOpen(true)}
              onRefresh={() => void syncWithIdeCrm(selectedProjectId, selectedManagementId)}
              onBack={() => handleSelectManagement(null)}
              onSelectProject={(id) => handleSelectProject(id)}
              onUpdateProject={handleUpdateProjectById}
              onDeleteProject={handleDeleteProjectById}
              onLeaveProject={handleLeaveProjectById}
            />
          ) : (
            /* Nível 3: Dentro do Projeto (com Cabeçalho do Projeto reaproveitando o design da gestão) */
            <div className="space-y-3.5">
              {currentProject && (
                <ProjectHeader
                  project={currentProject}
                  management={currentManagement}
                  tasks={tasks}
                  members={projectDialogMembers}
                  canWrite={canWriteProjects}
                  isConnectedCrm={isConnectedCrm}
                  onOpenMembers={() => setIsProjectMembersOpen(true)}
                  onBack={() => {
                    if (currentManagement) {
                      handleSelectManagement(currentManagement.id);
                    }
                    handleSelectProject(null);
                  }}
                  onUpdateProject={handleUpdateProject}
                  onRefresh={() => void syncWithIdeCrm(selectedProjectId, selectedManagementId)}
                  bottomBar={
                    <ProjectViewToolbar
                      viewMode={viewMode}
                      onViewModeChange={handleViewModeChange}
                      customViews={customViews}
                      activeCustomViewId={activeCustomViewId}
                      onSelectCustomView={(v) => setActiveCustomViewId(v ? v.id : null)}
                      onOpenCreateCustomView={() => {
                        setEditingCustomView(null);
                        setIsCustomViewModalOpen(true);
                      }}
                      onEditCustomView={(v) => {
                        setEditingCustomView(v);
                        setIsCustomViewModalOpen(true);
                      }}
                      onDeleteCustomView={(v) => {
                        setViewToDelete(v);
                      }}
                      onReorderCustomViews={handleReorderCustomViews}
                      canWrite={canWriteProjects}
                      totalTasks={filteredTasks.length}
                      tasks={tasks}
                      taskSort={taskSort}
                      onTaskSortChange={handleTaskSortChange}
                      filters={filters}
                      onFilterChange={(next) => setFilters(next)}
                      isFiltered={isFiltered}
                      onClearFilters={handleClearFilters}
                      searchQuery={listSearch}
                      onSearchChange={setListSearch}
                      subtaskMode={subtaskMode}
                      onSubtaskModeChange={setSubtaskMode}
                      showClosedTasks={showClosedTasks}
                      onToggleShowClosedTasks={setShowClosedTasks}
                      onOpenFieldsModal={() => setIsFieldsModalOpen(true)}
                      onRefreshSync={() => void syncWithIdeCrm(selectedProjectId, selectedManagementId)}
                    />
                  }
                />
              )}

              {activeCustomView ? (
                <EmbeddedCustomView
                  view={activeCustomView}
                  canWrite={canWriteProjects}
                  onEditView={(v) => {
                    setEditingCustomView(v);
                    setIsCustomViewModalOpen(true);
                  }}
                  onClose={() => setActiveCustomViewId(null)}
                />
              ) : isSyncingTasks ? (
                viewMode === "kanban" ? (
                  <TaskKanbanSkeleton />
                ) : (
                  <TaskTableSkeleton />
                )
              ) : filteredTasks.length === 0 && isFiltered ? (
                <EmptyState
                  onAddTask={() => handleOpenNewTask("PENDENTE")}
                  isFiltered={isFiltered}
                  onClearFilters={handleClearFilters}
                />
              ) : viewMode === "canvas" && selectedProjectId ? (
                <ProjectTasksCanvas
                  projectId={selectedProjectId}
                  tasks={tasks}
                  members={activeProjectMembers}
                  canWrite={canWriteProjects}
                  onOpenTask={(taskId: string) => {
                    const target = tasks.find((t) => t.id === taskId);
                    if (target) {
                      handleOpenDetails(target);
                    }
                  }}
                />
              ) : viewMode === "calendar" || viewMode === "gantt" || viewMode === "workload" ? (
                <TaskAdditionalView
                  mode={viewMode}
                  tasks={filteredTasks}
                  allTasks={tasks}
                  projectId={selectedProjectId}
                  members={activeProjectMembers}
                  canWrite={canWriteProjects}
                  onOpen={handleOpenDetails}
                  onUpdateTask={canWriteProjects ? handleUpdateTask : undefined}
                  onChangeAssignee={canWriteProjects ? handleChangeAssignee : undefined}
                />
              ) : viewMode === "kanban" ? (
                <ErrorBoundary
                  title="Erro ao carregar o quadro Kanban"
                  description="Ocorreu um erro ao renderizar os cartões do Kanban."
                  secondaryAction={{
                    label: "Mudar para Tabela",
                    onClick: () => handleViewModeChange("table"),
                  }}
                >
                  <TaskKanban
                    tasks={filteredTasks}
                    members={activeProjectMembers}
                    onUpdateTask={handleUpdateTask}
                    onDeleteTask={handleDeleteTask}
                    onChangeAssignee={canWriteProjects ? handleChangeAssignee : undefined}
                    onOpenDetails={handleOpenDetails}
                    onQuickAdd={handleOpenNewTask}
                  />
                </ErrorBoundary>
              ) : (
                <div className="w-full overflow-x-auto">
                  <TaskTable
                    onChangeAssignee={handleChangeAssignee}
                    canCreate={canWriteProjects}
                    connected={isConnectedCrm}
                    key={`${currentUser?.id ?? "anon"}:${selectedProjectId ?? "all"}`}
                    projectId={selectedProjectId}
                    projectMembers={activeProjectMembers}
                    membersLoaded={Boolean(selectedProjectId && projectMembers?.projectId === selectedProjectId)}
                    tasks={filteredTasks}
                    groupBy={groupBy}
                    onUpdateTask={handleUpdateTask}
                    onDeleteTask={handleDeleteTask}
                    onOpenDetails={handleOpenDetails}
                    onAddTask={handleAddTask}
                    onUpdateSubtasks={handleUpdateTaskSubtasks}
                    onReorderTasks={handleReorderTask}
                    onBatchReorderTasks={handleBatchReorderTask}
                    isFieldsModalOpen={isFieldsModalOpen}
                    onOpenFieldsModal={() => setIsFieldsModalOpen(true)}
                    onCloseFieldsModal={() => setIsFieldsModalOpen(false)}
                    subtaskMode={subtaskMode}
                    showClosedSubtasks={showClosedSubtasks}
                  />
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {/* Task Creation & Inspection Modal */}
      <TaskModal
        isOpen={isModalOpen}
        onClose={() => {
          isModalDirtyRef.current = false;
          setHasModalRemoteConflict(false);
          setIsModalOpen(false);
        }}
        task={selectedTask}
        tasks={tasks}
        onNavigateToTask={(taskId) => {
          const target = tasks.find((x) => x.id === taskId);
          if (target) {
            handleOpenDetails(target);
          }
        }}
        syncError={syncError}
        remoteConflictWarning={hasModalRemoteConflict}
        onReloadRemote={() => {
          isModalDirtyRef.current = false;
          setHasModalRemoteConflict(false);
          void loadTasks(selectedProjectId, selectedManagementId, undefined, true);
        }}
        onDirtyChange={(dirty) => {
          isModalDirtyRef.current = dirty;
        }}
        currentUser={currentUser}
        members={activeProjectMembers}
        onChangeAssignee={selectedTask ? handleChangeAssignee : undefined}
        initialStatus={modalInitialStatus}
        onSave={handleSaveFromModal}
        onUpdateTask={handleUpdateTask}
        onDelete={handleDeleteTask}
        onUpdateSubtasks={handleUpdateTaskSubtasks}
        onAddComment={handleAddTaskComment}
      />

      {currentProject && (
        <MembersDialog
          open={isProjectMembersOpen}
          onOpenChange={setIsProjectMembersOpen}
          title={`Membros de ${currentProject.name}`}
          description="Pessoas liberadas no funil operacional deste projeto."
          members={projectDialogMembers}
          availableUsers={allKnownUsers}
          loading={Boolean(isConnectedCrm && selectedProjectId && projectMembers?.projectId !== selectedProjectId)}
          canManageMembers={effectiveCanManageProjectMembers}
          currentUserId={currentUser?.id}
          currentUserEmail={currentUser?.email}
          entityType="project"
          onChangeRole={handleUpdateProjectMemberRole}
          onRemoveMember={handleRemoveProjectMember}
          onAddMember={handleAddProjectMember}
          onSelfLeave={() => handleSelectProject(null)}
        />
      )}

      {activeDialogManagement && (
        <MembersDialog
          open={Boolean(activeDialogManagement)}
          onOpenChange={(open) => {
            if (!open) setManagementForMembersDialog(null);
          }}
          title={`Membros de ${activeDialogManagement.name}`}
          description="Pessoas liberadas no funil operacional desta gestão."
          members={dialogManagementMembers}
          availableUsers={allKnownUsers}
          canManageMembers={canManageProjectMembers}
          currentUserId={currentUser?.id}
          currentUserEmail={currentUser?.email}
          entityType="management"
          onChangeRole={handleUpdateManagementMemberRoleFromDialog}
          onRemoveMember={handleRemoveManagementMemberFromDialog}
          onAddMember={handleAddManagementMemberFromDialog}
          onSelfLeave={() => {
            setManagementForMembersDialog(null);
            void handleLeaveManagementById(activeDialogManagement.id);
          }}
        />
      )}

      {/* Modal de Conexão e Sincronização com o IDE CRM */}
      <CrmConnectionDialog
        isOpen={isCrmModalOpen}
        onClose={() => setIsCrmModalOpen(false)}
        isConnected={isConnectedCrm}
        isApiReachable={isApiReachable}
        currentUser={currentUser}
        onSuccessConnect={() => syncWithIdeCrm(selectedProjectId, selectedManagementId)}
        onDisconnect={handleDisconnectCrm}
      />

      {/* Modal de Criação / Edição de Visualizações Personalizadas */}
      <CustomViewModal
        open={isCustomViewModalOpen}
        onOpenChange={(open) => {
          setIsCustomViewModalOpen(open);
          if (!open) setEditingCustomView(null);
        }}
        view={editingCustomView}
        projectId={selectedProjectId || ""}
        onSave={handleSaveCustomView}
      />

      {/* Modal de Confirmação para Excluir Visualização Personalizada */}
      {viewToDelete && (
        <Dialog
          open={Boolean(viewToDelete)}
          onOpenChange={(open) => !open && setViewToDelete(null)}
        >
          <DialogContent className="sm:max-w-[400px] p-5">
            <DialogHeader>
              <DialogTitle className="text-sm font-semibold">
                Excluir visualização
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-1.5">
                Tem certeza de que deseja remover a visualização{" "}
                <strong className="text-foreground">{viewToDelete.name}</strong>{" "}
                deste projeto? Esta ação não pode ser desfeita.
              </DialogDescription>
            </DialogHeader>
            <DialogFooter className="gap-2 sm:gap-0 mt-4">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setViewToDelete(null)}
                className="cursor-pointer text-xs"
              >
                Cancelar
              </Button>
              <Button
                variant="destructive"
                size="sm"
                onClick={() => handleDeleteCustomView(viewToDelete.id)}
                className="cursor-pointer text-xs"
              >
                Excluir
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {/* Botão Flutuante Móvel (+ Nova Tarefa) Estilo Notion / ClickUp */}
      <MobileFab
        onClick={() => handleOpenNewTask("PENDENTE")}
        disabled={!canWriteProjects}
        hasBottomNav={true}
      />

      {/* Barra de Navegação Inferior Móvel Estilo Notion / ClickUp */}
      <MobileBottomNav
        activeTab={
          isCalendarPage
            ? "calendar"
            : selectedProjectId
            ? "tasks"
            : selectedManagementId
            ? "projects"
            : "home"
        }
        onSelectTab={(tab) => {
          if (tab === "home") {
            handleSelectProject(null);
            handleSelectManagement(null);
            if (isSecondaryPage) router.push("/");
          } else if (tab === "projects") {
            handleSelectProject(null);
            if (isSecondaryPage) router.push("/");
          } else if (tab === "tasks") {
            if (!selectedProjectId && effectiveProjects.length > 0) {
              handleSelectProject(effectiveProjects[0].id);
            }
            if (isSecondaryPage) router.push("/");
          } else if (tab === "calendar") {
            router.push("/projects/calendar");
          } else if (tab === "menu") {
            setIsMobileMenuOpen(true);
          }
        }}
      />

      {/* Gaveta Móvel de Preferências e Menu */}
      <MobileMenuDrawer
        isOpen={isMobileMenuOpen}
        onClose={() => setIsMobileMenuOpen(false)}
        currentUser={currentUser}
        onLogout={() => void handleDisconnectCrm()}
      />
    </div>
  );
}
