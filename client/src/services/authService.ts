import { supabase } from './supabase';

/** Reject if `promise` has not settled within `ms` (supabase auth calls can hang on the auth lock). */
function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

export type UserRole = 'super_admin' | 'admin' | 'employee';

export interface User {
  id: string;
  email: string;
  role: UserRole;
  company_id?: string;
  employee_id?: string;
  is_active: boolean;
}

export interface UserRoleData {
  id: string;
  user_id: string;
  email: string;
  role: UserRole;
  company_id?: string;
  employee_id?: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

class AuthService {
  async signIn(email: string, password: string): Promise<{ user: User | null; error: Error | null }> {
    try {
      // Sign in with Supabase Auth
      const { data: authData, error: authError } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (authError) {
        return { user: null, error: authError };
      }

      if (!authData.user) {
        return { user: null, error: new Error('No user returned from authentication') };
      }

      // Get user role from user_roles table
      const { data: roleData, error: roleError } = await supabase
        .from('user_roles')
        .select('*')
        .eq('user_id', authData.user.id)
        .eq('is_active', true)
        .single();

      if (roleError || !roleData) {
        return { user: null, error: new Error('User role not found. Please contact administrator.') };
      }

      const user: User = {
        id: authData.user.id,
        email: roleData.email,
        role: roleData.role as UserRole,
        company_id: roleData.company_id || undefined,
        employee_id: roleData.employee_id || undefined,
        is_active: roleData.is_active,
      };

      // Store user in session storage
      sessionStorage.setItem('user', JSON.stringify(user));
      if (authData.session?.access_token) {
        sessionStorage.setItem('access_token', authData.session.access_token);
      }
      if (authData.session?.refresh_token) {
        sessionStorage.setItem('refresh_token', authData.session.refresh_token);
      }

      return { user, error: null };
    } catch (error) {
      return { user: null, error: error as Error };
    }
  }

  /**
   * Temporary demo solution: Employee login using employee_id or external_id
   * Default password for all employees is "123456"
   */
  async signInAsEmployee(employeeIdOrExternalId: string, password: string = '123456'): Promise<{ user: User | null; error: Error | null }> {
    try {
      // Validate password (default is 123456)
      if (password !== '123456') {
        return { user: null, error: new Error('Invalid password. Default password is 123456') };
      }

      // Find employee by employee_id or external_id using API
      const { adminApi } = await import('./api');
      
      let employeeData: any = null;
      
      try {
        // Search by employee_id first
        const employeeIdResponse = await adminApi.get('/employees', {
          params: {
            select: '*',
            employee_id: `eq.${employeeIdOrExternalId}`,
            limit: 1
          }
        });
        
        if (employeeIdResponse.data && employeeIdResponse.data.length > 0) {
          employeeData = employeeIdResponse.data[0];
        } else {
          // Search by external_id
          const externalIdResponse = await adminApi.get('/employees', {
            params: {
              select: '*',
              external_id: `eq.${employeeIdOrExternalId}`,
              limit: 1
            }
          });
          
          if (externalIdResponse.data && externalIdResponse.data.length > 0) {
            employeeData = externalIdResponse.data[0];
          }
        }
      } catch (searchError) {
        console.error('Error searching for employee:', searchError);
        return { user: null, error: new Error('Failed to search for employee. Please try again.') };
      }

      if (!employeeData) {
        return { user: null, error: new Error('Employee not found. Please check your Employee ID or External ID.') };
      }

      if (!employeeData.company_id) {
        return { user: null, error: new Error('Employee is not associated with a company.') };
      }

      // Create a temporary user object for employee
      const user: User = {
        id: employeeData.id,
        email: employeeData.email || `${employeeData.employee_id}@employee.local`,
        role: 'employee' as UserRole,
        company_id: employeeData.company_id,
        employee_id: employeeData.id,
        is_active: employeeData.status === 'Active',
      };

      // Store user in session storage
      sessionStorage.setItem('user', JSON.stringify(user));
      sessionStorage.setItem('employee_data', JSON.stringify(employeeData));
      
      // Create a mock session token for demo purposes
      sessionStorage.setItem('access_token', `demo_token_${employeeData.id}`);

      return { user, error: null };
    } catch (error) {
      console.error('Error in employee login:', error);
      return { user: null, error: error as Error };
    }
  }

  async signOut(): Promise<void> {
    // Clear the app's own copy of the session first, so the user is signed out of the
    // app even if Supabase's signOut() is slow or stuck on its auth lock.
    for (const store of [sessionStorage, localStorage]) {
      ['user', 'access_token', 'refresh_token', 'employee_data', 'manus-runtime-user-info'].forEach((k) =>
        store.removeItem(k),
      );
    }
    try {
      await withTimeout(supabase.auth.signOut(), 3_000);
    } catch (error) {
      console.error('Error during sign out:', error);
    }
    // If Supabase could not finish, remove its stored session too.
    for (const store of [localStorage, sessionStorage]) {
      Object.keys(store)
        .filter((k) => k.startsWith('sb-') && k.endsWith('-auth-token'))
        .forEach((k) => store.removeItem(k));
    }
  }

  async getCurrentUser(): Promise<User | null> {
    try {
      // Check session storage first
      const storedUser = sessionStorage.getItem('user');
      if (storedUser) {
        return JSON.parse(storedUser);
      }

      // Get current session from Supabase (bounded: getSession() can wait on the auth lock)
      const result = await withTimeout(supabase.auth.getSession(), 5_000).catch(() => null);
      const session = result?.data.session;

      if (!result || result.error || !session) {
        return null;
      }

      // Get user role
      const { data: roleData, error: roleError } = await supabase
        .from('user_roles')
        .select('*')
        .eq('user_id', session.user.id)
        .eq('is_active', true)
        .single();

      if (roleError || !roleData) {
        return null;
      }

      const user: User = {
        id: session.user.id,
        email: roleData.email,
        role: roleData.role as UserRole,
        company_id: roleData.company_id || undefined,
        employee_id: roleData.employee_id || undefined,
        is_active: roleData.is_active,
      };

      sessionStorage.setItem('user', JSON.stringify(user));
      return user;
    } catch (error) {
      console.error('Error getting current user:', error);
      return null;
    }
  }

  async createUser(email: string, password: string, role: UserRole, companyId?: string, employeeId?: string): Promise<{ user: User | null; error: Error | null }> {
    try {
      // Create user in Supabase Auth
      const { data: authData, error: authError } = await supabase.auth.signUp({
        email,
        password,
      });

      if (authError || !authData.user) {
        return { user: null, error: authError || new Error('Failed to create user') };
      }

      // Create user role entry
      const { data: roleData, error: roleError } = await supabase
        .from('user_roles')
        .insert({
          user_id: authData.user.id,
          email,
          role,
          company_id: companyId || null,
          employee_id: employeeId || null,
          is_active: true,
        })
        .select()
        .single();

      if (roleError || !roleData) {
        // Clean up auth user if role creation fails
        await supabase.auth.admin.deleteUser(authData.user.id);
        return { user: null, error: roleError || new Error('Failed to create user role') };
      }

      const user: User = {
        id: authData.user.id,
        email: roleData.email,
        role: roleData.role as UserRole,
        company_id: roleData.company_id || undefined,
        employee_id: roleData.employee_id || undefined,
        is_active: roleData.is_active,
      };

      return { user, error: null };
    } catch (error) {
      return { user: null, error: error as Error };
    }
  }

  // Check if user has permission
  hasPermission(user: User | null, requiredRole: UserRole | UserRole[]): boolean {
    if (!user || !user.is_active) return false;

    const roles = Array.isArray(requiredRole) ? requiredRole : [requiredRole];
    
    // Super admin has all permissions
    if (user.role === 'super_admin') return true;
    
    // Check if user's role is in the required roles array
    // This handles cases like ['super_admin', 'admin'] where admin should have access
    if (roles.includes(user.role)) return true;
    
    return false;
  }

  // Check if user can access company data
  canAccessCompany(user: User | null, companyId: string): boolean {
    if (!user || !user.is_active) return false;
    
    // Super admin can access all companies
    if (user.role === 'super_admin') return true;
    
    // Admin and employee can only access their own company
    return user.company_id === companyId;
  }
}

export const authService = new AuthService();

