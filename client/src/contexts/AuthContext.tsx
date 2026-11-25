import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { authService, User } from '../services/authService';
import { supabase } from '../services/supabase';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<{ error: Error | null }>;
  signInAsEmployee: (employeeIdOrExternalId: string, password?: string) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  hasPermission: (requiredRole: 'super_admin' | 'admin' | 'employee' | Array<'super_admin' | 'admin' | 'employee'>) => boolean;
  canAccessCompany: (companyId: string) => boolean;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    // Check for existing session on mount
    checkSession();
    
    // Listen for auth state changes
    // Never await Supabase calls inside this callback: supabase-js holds its auth lock
    // while the callback runs, so awaiting another auth/database call here deadlocks
    // every later getSession()/signOut() (the app then hangs on "Loading…").
    // Defer the work until after the callback has returned instead.
    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        if (event === 'SIGNED_IN' && session) {
          setTimeout(() => {
            void loadUser();
          }, 0);
        } else if (event === 'SIGNED_OUT') {
          setUser(null);
        }
      }
    );

    return () => {
      subscription.unsubscribe();
    };

    // Cleanup handled in the promise
  }, []);

  const checkSession = async () => {
    try {
      const currentUser = await authService.getCurrentUser();
      setUser(currentUser);
    } catch (error) {
      console.error('Error checking session:', error);
      setUser(null);
    } finally {
      setLoading(false);
    }
  };

  const loadUser = async () => {
    try {
      const currentUser = await authService.getCurrentUser();
      setUser(currentUser);
    } catch (error) {
      console.error('Error loading user:', error);
      setUser(null);
    }
  };

  const signIn = async (email: string, password: string) => {
    setLoading(true);
    try {
      const { user: signedInUser, error } = await authService.signIn(email, password);
      if (error) {
        return { error };
      }
      setUser(signedInUser);
      return { error: null };
    } catch (error) {
      return { error: error as Error };
    } finally {
      setLoading(false);
    }
  };

  const signInAsEmployee = async (employeeIdOrExternalId: string, password: string = '123456') => {
    setLoading(true);
    try {
      const { user: signedInUser, error } = await authService.signInAsEmployee(employeeIdOrExternalId, password);
      if (error) {
        return { error };
      }
      setUser(signedInUser);
      return { error: null };
    } catch (error) {
      return { error: error as Error };
    } finally {
      setLoading(false);
    }
  };

  const signOut = async () => {
    // Drop the user right away; authService.signOut() clears storage first and never hangs.
    setUser(null);
    try {
      await authService.signOut();
    } catch (error) {
      console.error('Error signing out:', error);
    }
  };

  const hasPermission = (requiredRole: 'super_admin' | 'admin' | 'employee' | Array<'super_admin' | 'admin' | 'employee'>) => {
    return authService.hasPermission(user, requiredRole);
  };

  const canAccessCompany = (companyId: string) => {
    return authService.canAccessCompany(user, companyId);
  };

  const refreshUser = async () => {
    await loadUser();
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        signIn,
        signInAsEmployee,
        signOut,
        hasPermission,
        canAccessCompany,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}

