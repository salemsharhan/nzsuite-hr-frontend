import React, { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'wouter';
import i18n from '../utils/i18n';
import { getEmployeeDisplayName, getEmployeeInitials } from '../utils/employeeName';
import { 
  Search, 
  Plus, 
  Filter, 
  MoreHorizontal, 
  Mail, 
  Phone, 
  MapPin,
  User,
  Copy,
  Clock,
  Calendar,
  Check,
  Timer,
  Edit,
  Trash2,
  X,
  ArrowRightLeft,
  Building2,
  Loader2
} from 'lucide-react';
import { Card, CardContent, CardHeader, CardTitle, Button, Input, Badge, Tabs, TabsList, TabsTrigger, TabsContent } from '../components/common/UIComponents';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select';
import Modal from '../components/common/Modal';
import { employeeService, Employee } from '../services/employeeService';
import { departmentService, Department } from '../services/departmentService';
import { roleService, Role } from '../services/roleService';
import { jobService, Job } from '../services/jobService';
import { companySettingsService, EmployeeShift } from '../services/companySettingsService';
import { employeeEducationService, EmployeeEducation } from '../services/employeeEducationService';
import { employeeBankDetailsService } from '../services/employeeBankDetailsService';
import { useAuth } from '../contexts/AuthContext';
import { Textarea } from '../components/ui/textarea';
import { Label } from '../components/ui/label';
import { GraduationCap, CreditCard } from 'lucide-react';
import { Checkbox } from '../components/ui/checkbox';
import { companyService, type Company } from '../services/companyService';
import { toast } from 'sonner';

// Order of the steps in the add/edit employee wizard (used for Next / step counter)
const EMPLOYEE_FORM_STEPS = ['basic', 'contact', 'employment', 'emergency', 'working-hours', 'education', 'bank'] as const;

export default function EmployeeListPage() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const [, navigate] = useLocation();
  const isSuperAdmin = user?.role === 'super_admin';
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [filterDept, setFilterDept] = useState('All');
  const [activeTab, setActiveTab] = useState('basic');
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  const [companies, setCompanies] = useState<Company[]>([]);
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<string>>(new Set());
  const [transferModalOpen, setTransferModalOpen] = useState(false);
  const [targetCompanyId, setTargetCompanyId] = useState('');
  const [transferring, setTransferring] = useState(false);
  
  // Shifts state - array of shifts for each day (0=Sunday, 1=Monday, ..., 6=Saturday)
  const [shifts, setShifts] = useState<Record<number, Array<{
    id?: string;
    shift_name: string;
    start_time: string;
    end_time: string;
    break_duration_minutes: number;
  }>>>({
    0: [], // Sunday
    1: [], // Monday
    2: [], // Tuesday
    3: [], // Wednesday
    4: [], // Thursday
    5: [], // Friday
    6: []  // Saturday
  });
  
  // Masters data
  const [departments, setDepartments] = useState<Department[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState<string>('');
  const [availableJobs, setAvailableJobs] = useState<Job[]>([]);
  
  // Form State
  const [fingerprintCodeError, setFingerprintCodeError] = useState<string>('');
  const [emailError, setEmailError] = useState<string>('');
  const [savingEmployee, setSavingEmployee] = useState(false);
  const [newEmployee, setNewEmployee] = useState({
    // Basic Information
    first_name: '',
    middle_name: '',
    last_name: '',
    arabic_first_name: '',
    arabic_middle_name: '',
    arabic_last_name: '',
    email: '',
    fingerprint_machine_code: '', // Machine code from fingerprint device
    phone: '',
    alternate_phone: '',
    date_of_birth: '',
    gender: '',
    marital_status: '',
    nationality: '',
    
    // Address
    address: '',
    city: '',
    state: '',
    country: '',
    postal_code: '',
    
    // Emergency Contact
    emergency_contact_name: '',
    emergency_contact_phone: '',
    emergency_contact_relationship: '',
    
    // Employment Details
    department_id: '',
    role_id: '',
    job_id: '',
    employment_type: 'Full Time',
    join_date: new Date().toISOString().split('T')[0],
    base_salary: '',
    on_paper_salary: '',
    work_location: 'Office',
    reporting_manager_id: '',
    
    // Salary Allowances
    housing_allowance: '',
    transport_allowance: '',
    meal_allowance: '',
    medical_allowance: '',
    other_allowances: '',
    
    // Additional
    notes: '',
    
    // Legacy field (kept for backward compatibility)
    flexible_hours: false
  });

  // Education records state (array of education entries)
  const [educationRecords, setEducationRecords] = useState<Array<{
    institution_name: string;
    place_of_graduation: string;
    graduation_year: number;
    degree_type: string;
    field_of_study: string;
    grade_or_gpa: string;
    is_primary: boolean;
    notes: string;
  }>>([]);

  // Bank details state
  const [bankDetails, setBankDetails] = useState({
    bank_name: '',
    account_number: '',
    account_holder_name: '',
    branch_name: '',
    branch_code: '',
    iban: '',
    swift_code: '',
    account_type: '',
    currency: 'USD',
    notes: ''
  });
  
  // Calculate total salary (base + allowances)
  const totalSalary = useMemo(() => {
    const base = parseFloat(newEmployee.base_salary) || 0;
    const housing = parseFloat(newEmployee.housing_allowance) || 0;
    const transport = parseFloat(newEmployee.transport_allowance) || 0;
    const meal = parseFloat(newEmployee.meal_allowance) || 0;
    const medical = parseFloat(newEmployee.medical_allowance) || 0;
    const other = parseFloat(newEmployee.other_allowances) || 0;
    return base + housing + transport + meal + medical + other;
  }, [newEmployee.base_salary, newEmployee.housing_allowance, newEmployee.transport_allowance, newEmployee.meal_allowance, newEmployee.medical_allowance, newEmployee.other_allowances]);

  // Real-time API validation for fingerprint machine code with debouncing
  useEffect(() => {
    if (!newEmployee.fingerprint_machine_code || newEmployee.fingerprint_machine_code.trim() === '') {
      setFingerprintCodeError('');
      return;
    }

    const machineCode = newEmployee.fingerprint_machine_code.trim();
    
    // Debounce: wait 500ms after user stops typing before making API call
    const timeoutId = setTimeout(async () => {
      if (machineCode) {
        try {
          const exists = await employeeService.checkFingerprintCodeExists(
            machineCode,
            editingEmployee?.id
          );
          
          if (exists) {
            setFingerprintCodeError(t('employees.fingerprintCodeExists') || 'This fingerprint machine code is already assigned to another employee.');
          } else {
            setFingerprintCodeError('');
          }
        } catch (error) {
          console.error('Error validating fingerprint code:', error);
          // Don't show error on API failure, allow user to continue
          setFingerprintCodeError('');
        }
      } else {
        setFingerprintCodeError('');
      }
    }, 500); // 500ms debounce delay

    // Cleanup timeout on next keystroke
    return () => clearTimeout(timeoutId);
  }, [newEmployee.fingerprint_machine_code, editingEmployee?.id, t]);

  useEffect(() => {
    loadEmployees();
    loadMasters();
    if (isSuperAdmin) {
      companyService.getAll().then(setCompanies).catch((err) => {
        console.error('Failed to load companies:', err);
      });
    }
  }, [isSuperAdmin]);

  useEffect(() => {
    if (selectedRoleId) {
      loadJobsForRole(selectedRoleId);
    } else {
      setAvailableJobs([]);
    }
  }, [selectedRoleId]);

  // Load salary config when role and job are selected
  useEffect(() => {
    const loadSalaryConfig = async () => {
      // Only load config if both role_id and job_id are selected and we're creating a new employee
      if (newEmployee.role_id && newEmployee.job_id && !editingEmployee && user?.company_id) {
        try {
          const configs = await companySettingsService.getRoleSalaryConfigs(
            user.company_id,
            newEmployee.role_id,
            newEmployee.job_id
          );
          
          // Get the most recent active config (already sorted by created_at desc)
          const config = configs.find(c => c.is_active) || configs[0];
          
          if (config) {
            // Pre-fill salary fields with config values, but only if fields are empty
            // This allows users to edit the values if they've already entered something
            setNewEmployee(prev => {
              // Helper to check if a field is truly empty
              const isEmpty = (value: any) => {
                if (value === null || value === undefined) return true;
                if (typeof value === 'string') return value.trim() === '';
                if (typeof value === 'number') return false; // Numbers are never "empty"
                return !value;
              };
              
              return {
                ...prev,
                base_salary: isEmpty(prev.base_salary) ? config.base_salary.toString() : prev.base_salary,
                housing_allowance: isEmpty(prev.housing_allowance) ? config.housing_allowance.toString() : prev.housing_allowance,
                transport_allowance: isEmpty(prev.transport_allowance) ? config.transport_allowance.toString() : prev.transport_allowance,
                meal_allowance: isEmpty(prev.meal_allowance) ? config.meal_allowance.toString() : prev.meal_allowance,
                medical_allowance: isEmpty(prev.medical_allowance) ? config.medical_allowance.toString() : prev.medical_allowance,
                other_allowances: isEmpty(prev.other_allowances) ? config.other_allowances.toString() : prev.other_allowances,
              };
            });
          }
        } catch (error) {
          console.error('Error loading salary config:', error);
          // Silently fail - don't prevent user from creating employee
        }
      }
    };

    loadSalaryConfig();
  }, [newEmployee.role_id, newEmployee.job_id, editingEmployee, user?.company_id]);

  const loadMasters = async () => {
    try {
      const [depts, rolesData] = await Promise.all([
        departmentService.getAll(),
        roleService.getAll()
      ]);
      setDepartments(depts);
      setRoles(rolesData);
    } catch (error) {
      console.error('Failed to load masters:', error);
    }
  };

  const loadJobsForRole = async (roleId: string) => {
    try {
      const jobsData = await jobService.getByRoleId(roleId);
      setAvailableJobs(jobsData);
    } catch (error) {
      console.error('Failed to load jobs:', error);
      setAvailableJobs([]);
    }
  };

  const loadEmployees = async () => {
    try {
      // Pass company_id for admin users to filter employees by company
      const data = await employeeService.getAll(user?.company_id);
      setEmployees(data);
    } catch (error) {
      console.error('Failed to load employees:', error);
    } finally {
      setLoading(false);
    }
  };

  // Calculate hours from start and end time
  const calculateHours = (start: string, end: string, breakMinutes: number = 60) => {
    if (!start || !end) return 0;
    const [startHour, startMin] = start.split(':').map(Number);
    const [endHour, endMin] = end.split(':').map(Number);
    const startTotal = startHour * 60 + startMin;
    const endTotal = endHour * 60 + endMin;
    const totalMinutes = endTotal - startTotal - breakMinutes;
    return Math.max(0, totalMinutes / 60);
  };

  // Add a new shift to a day (dayOfWeek: 0=Sunday, 1=Monday, ..., 6=Saturday)
  const addShift = (dayOfWeek: number) => {
    setShifts({
      ...shifts,
      [dayOfWeek]: [
        ...shifts[dayOfWeek],
        {
          shift_name: '',
          start_time: '09:00',
          end_time: '17:00',
          break_duration_minutes: 60
        }
      ]
    });
  };

  // Remove a shift from a day
  const removeShift = (dayOfWeek: number, index: number) => {
    setShifts({
      ...shifts,
      [dayOfWeek]: shifts[dayOfWeek].filter((_, i) => i !== index)
    });
  };

  // Update a shift
  const updateShift = (dayOfWeek: number, index: number, field: string, value: any) => {
    const updatedShifts = [...shifts[dayOfWeek]];
    updatedShifts[index] = { ...updatedShifts[index], [field]: value };
    setShifts({ ...shifts, [dayOfWeek]: updatedShifts });
  };

  // Calculate total hours for a day
  const calculateDayHours = (dayOfWeek: number): number => {
    return shifts[dayOfWeek].reduce((total, shift) => {
      return total + calculateHours(shift.start_time, shift.end_time, shift.break_duration_minutes);
    }, 0);
  };

  // Duplicate shifts to other days
  const duplicateShifts = (sourceDayOfWeek: number, targetDaysOfWeek: number[]) => {
    const sourceShifts = shifts[sourceDayOfWeek];
    const updates: any = {};
    targetDaysOfWeek.forEach(day => {
      updates[day] = sourceShifts.map(shift => ({ ...shift }));
    });
    setShifts({ ...shifts, ...updates });
  };

  // Load employee data into form for editing
  const filteredEmployees = employees.filter(emp => {
    const fullName = getEmployeeDisplayName(emp);
    const matchesSearch = fullName.toLowerCase().includes(searchTerm.toLowerCase()) || 
                          emp.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
                          (emp.employee_id || emp.employeeId || '').toLowerCase().includes(searchTerm.toLowerCase());
    const matchesDept = filterDept === 'All' || emp.department === filterDept;
    return matchesSearch && matchesDept;
  });

  const companiesById = useMemo(() => {
    const map: Record<string, Company> = {};
    companies.forEach((c) => {
      map[c.id] = c;
    });
    return map;
  }, [companies]);

  const selectedCount = selectedEmployeeIds.size;

  const toggleEmployeeSelection = (employeeId: string, checked: boolean) => {
    setSelectedEmployeeIds((prev) => {
      const next = new Set(prev);
      if (checked) next.add(employeeId);
      else next.delete(employeeId);
      return next;
    });
  };

  const selectAllFiltered = () => {
    setSelectedEmployeeIds(new Set(filteredEmployees.map((e) => e.id)));
  };

  const clearSelection = () => {
    setSelectedEmployeeIds(new Set());
  };

  const openTransferModal = () => {
    if (selectedCount === 0) {
      toast.error(t('employees.selectEmployeesFirst'));
      return;
    }
    setTargetCompanyId('');
    setTransferModalOpen(true);
  };

  const handleTransferEmployees = async () => {
    if (!targetCompanyId) {
      toast.error(t('employees.selectTargetCompany'));
      return;
    }

    const ids = Array.from(selectedEmployeeIds);
    setTransferring(true);
    try {
      const result = await employeeService.transferEmployeesToCompany(ids, targetCompanyId);
      if (result.failed === 0) {
        toast.success(t('employees.transferEmployeesSuccess', { count: result.success }));
      } else if (result.success > 0) {
        toast.warning(
          t('employees.transferEmployeesPartial', { success: result.success, failed: result.failed })
        );
      } else {
        toast.error(t('employees.transferEmployeesFailed'));
      }

      setTransferModalOpen(false);
      setSelectedEmployeeIds(new Set());
      setTargetCompanyId('');
      await loadEmployees();
    } catch (error) {
      console.error('Transfer failed:', error);
      toast.error(t('employees.transferEmployeesFailed'));
    } finally {
      setTransferring(false);
    }
  };

  const departmentNames = ['All', ...Array.from(new Set(employees.map(e => e.department || 'Unassigned')))];


  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-3xl font-bold font-heading tracking-tight text-foreground">{t('employees.title')}</h1>
          <p className="text-muted-foreground mt-1">Manage your organization's workforce.</p>
        </div>
        <Button variant="primary" onClick={() => navigate('/employees/new')}>
          <Plus size={18} className="mr-2 rtl:ml-2 rtl:mr-0" />
          {t('employees.addEmployee')}
        </Button>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-4">
          <div className="flex flex-col md:flex-row gap-4">
            <div className="relative flex-1">
              <Search size={18} className="absolute left-3 rtl:right-3 rtl:left-auto top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input 
                placeholder={t('common.search')} 
                className="pl-10 rtl:pr-10 rtl:pl-3"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
              />
            </div>
            <div className="flex gap-2 overflow-x-auto pb-2 md:pb-0">
              {departmentNames.map(dept => (
                <Button 
                  key={dept}
                  variant={filterDept === dept ? 'primary' : 'outline'}
                  size="sm"
                  onClick={() => setFilterDept(dept)}
                  className="whitespace-nowrap"
                >
                  {dept}
                </Button>
              ))}
            </div>
            <Button variant="outline" size="icon">
              <Filter size={18} />
            </Button>
          </div>
          {isSuperAdmin && filteredEmployees.length > 0 && (
            <div className="flex flex-wrap items-center gap-3 mt-4 pt-4 border-t border-border/60">
              <span className="text-sm text-muted-foreground">
                {t('employees.selectedCount', { count: selectedCount })}
              </span>
              <Button variant="outline" size="sm" onClick={selectAllFiltered}>
                {t('employees.selectAll')}
              </Button>
              <Button variant="outline" size="sm" onClick={clearSelection} disabled={selectedCount === 0}>
                {t('employees.clearSelection')}
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={openTransferModal}
                disabled={selectedCount === 0}
              >
                <ArrowRightLeft size={14} className="mr-1.5 rtl:ml-1.5 rtl:mr-0" />
                {t('employees.transferToCompany')}
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Employee Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {loading ? (
          <div className="col-span-full text-center py-12 text-muted-foreground">{t('common.loading')}</div>
        ) : filteredEmployees.length === 0 ? (
          <div className="col-span-full text-center py-12 text-muted-foreground">{t('common.noData')}</div>
        ) : filteredEmployees.map((employee) => (
          <Card 
            key={employee.id} 
            className={`group hover:border-primary/50 transition-colors ${
              selectedEmployeeIds.has(employee.id) ? 'border-primary ring-1 ring-primary/30' : ''
            }`}
          >
            <CardContent className="p-6">
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-4">
                  {isSuperAdmin && (
                    <Checkbox
                      checked={selectedEmployeeIds.has(employee.id)}
                      onCheckedChange={(checked) =>
                        toggleEmployeeSelection(employee.id, checked === true)
                      }
                      onClick={(e) => e.stopPropagation()}
                      aria-label={t('employees.selectAll')}
                    />
                  )}
                  <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center text-primary font-bold text-lg border border-white/10 overflow-hidden">
                    {employee.avatar_url ? (
                      <img src={employee.avatar_url} alt="" className="w-full h-full object-cover" />
                    ) : (
                      <span>{getEmployeeInitials(employee)}</span>
                    )}
                  </div>
                  <div>
                    <h3 className="font-bold text-foreground" dir={i18n.language === 'ar' ? 'rtl' : 'ltr'}>{getEmployeeDisplayName(employee)}</h3>
                    <p className="text-xs text-muted-foreground">{employee.designation}</p>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-1">
                  {isSuperAdmin && employee.company_id && (
                    <Badge variant="outline" className="text-[10px] max-w-[120px] truncate">
                      <Building2 size={10} className="mr-1 inline shrink-0" />
                      {companiesById[employee.company_id]?.name || t('common.other')}
                    </Badge>
                  )}
                  <Badge variant={employee.status === 'Active' ? 'success' : 'warning'}>
                    {employee.status}
                  </Badge>
                  <Badge variant="outline" className="text-[10px]">
                    {employee.employment_type || 'Full Time'}
                  </Badge>
                </div>
              </div>
              
              <div className="space-y-3 mb-6">
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <User size={14} className="shrink-0" />
                  <span>{employee.employee_id || employee.employeeId}</span>
                </div>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Mail size={14} className="shrink-0" />
                  <span className="truncate">{employee.email}</span>
                </div>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Phone size={14} className="shrink-0" />
                  <span>{employee.phone || 'N/A'}</span>
                </div>
                <div className="flex items-center gap-2 text-sm text-muted-foreground">
                  <MapPin size={14} className="shrink-0" />
                  <span>{employee.department}</span>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-4 border-t border-white/5">
                <Button 
                  variant="outline" 
                  size="sm" 
                  className="flex-1"
                  onClick={(e) => {
                    e.stopPropagation();
                    window.location.href = `/employees/${employee.id}`;
                  }}
                >
                  {t('common.view')}
                </Button>
                <Button 
                  variant="outline" 
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    navigate(`/employees/${employee.id}/edit`);
                  }}
                  className="flex-1"
                >
                  <Edit size={14} className="mr-1.5" />
                  {t('common.edit')}
                </Button>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {isSuperAdmin && (
        <Modal
          isOpen={transferModalOpen}
          onClose={() => {
            if (!transferring) setTransferModalOpen(false);
          }}
          title={t('employees.transferEmployeesTitle')}
          size="md"
        >
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              {t('employees.transferEmployeesDesc', { count: selectedCount })}
            </p>
            <div className="space-y-2">
              <Label htmlFor="transfer-company">{t('employees.company')}</Label>
              <Select value={targetCompanyId} onValueChange={setTargetCompanyId}>
                <SelectTrigger id="transfer-company">
                  <SelectValue placeholder={t('employees.selectCompany')} />
                </SelectTrigger>
                <SelectContent>
                  {companies.map((company) => (
                    <SelectItem key={company.id} value={company.id}>
                      {company.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                variant="outline"
                onClick={() => setTransferModalOpen(false)}
                disabled={transferring}
              >
                {t('common.cancel')}
              </Button>
              <Button variant="primary" onClick={() => void handleTransferEmployees()} disabled={transferring}>
                {transferring ? (
                  <Loader2 size={16} className="mr-2 animate-spin" />
                ) : (
                  <ArrowRightLeft size={16} className="mr-2" />
                )}
                {t('employees.transferEmployeesConfirm')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
