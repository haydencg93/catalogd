// Impoort supabase client
import { getSupabaseClient } from './core/supabase.js';
import './components/AppLoader.js';

// Check user status (logged in or not)
async function checkUserStatus() {
    const supabaseClient = await getSupabaseClient();
    
    // Wait for the web component to render before selecting it
    await customElements.whenDefined('app-header');
    const header = document.querySelector('app-header');
    
    // Calls the method to evaluate auth state and display the profile menu
    await header.initializeAuth(supabaseClient);
}

const infoLoader = document.getElementById('info-page-loader');
const infoContent = document.getElementById('info-content');

async function initializeInfoPage() {
    try {
        await checkUserStatus();
    } catch (err) {
        console.error('Info page init error:', err);
    } finally {
        infoLoader.stop();
        infoContent.hidden = false;
        infoContent.setAttribute('aria-busy', 'false');
    }
}

initializeInfoPage();